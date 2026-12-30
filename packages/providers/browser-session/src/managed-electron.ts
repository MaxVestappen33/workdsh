/** Browser worker backed by the Chromium already shipped inside Desktop's Electron. */

import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, type Browser, type BrowserContext } from 'playwright-core';
import type { ManagedChromium } from './managed-chromium.js';

async function vacantPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('browser worker did not reserve a TCP port');
  await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return address.port;
}

async function stopWorker(child: ChildProcess): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>(resolve => child.once('exit', () => resolve()));
  child.kill('SIGTERM');
  await Promise.race([exited, delay(3_000)]);
  if (child.exitCode === null && child.signalCode === null) {
    child.kill('SIGKILL');
    await exited;
  }
}

/** A failing worker explains itself on its output streams; keep the tail for the thrown error. */
function workerDetail(workerOutput: string): string {
  const collapsed = workerOutput.replace(/\s+/gu, ' ').trim();
  return collapsed.length === 0 ? '' : `; worker output: ${collapsed.slice(0, 600)}`;
}

/**
 * Chromium keeps handles on its profile for a moment after the worker exits, so
 * Windows reports EBUSY. A leftover temporary profile is harmless, and cleanup
 * must never mask the real result of the launch either way.
 */
async function removeProfile(directory: string): Promise<void> {
  try {
    await rm(directory, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  } catch { /* A locked temporary profile is left for the OS to reclaim. */ }
}

async function readyEndpoint(port: number, child: ChildProcess, workerOutput: () => string, signal?: AbortSignal): Promise<string> {
  const endpoint = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 15_000;
  let startupError: Error | undefined;
  child.once('error', error => { startupError = error; });
  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    if (startupError) throw startupError;
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`Electron browser worker exited before startup${workerDetail(workerOutput())}`);
    }
    try {
      const response = await fetch(`${endpoint}/json/list`, { signal: AbortSignal.timeout(500) });
      if (response.ok) {
        const pages = await response.json() as Array<{ type?: string }>;
        if (pages.some(page => page.type === 'page')) return endpoint;
      }
    } catch { /* Worker may still be starting. */ }
    await delay(50, undefined, { signal });
  }
  throw new Error(`Electron browser worker did not publish a page${workerDetail(workerOutput())}`);
}

/** 读取 worker 发布的原生 capturePage() 端点；旧版 worker 没有该文件时返回 undefined。 */
async function readCaptureEndpoint(profileDir: string, signal?: AbortSignal): Promise<{ url: string; token: string } | undefined> {
  const file = join(profileDir, 'workdsh-capture-endpoint');
  // CDP 页面可能在原生端点文件写入前就已就绪，短暂轮询避免启动竞态。
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    try {
      const raw = JSON.parse(await readFile(file, 'utf8')) as { port?: unknown; token?: unknown };
      if (typeof raw.port === 'number' && Number.isInteger(raw.port) && raw.port > 0
        && typeof raw.token === 'string' && raw.token.length > 0) {
        return { url: `http://127.0.0.1:${raw.port}`, token: raw.token };
      }
    } catch { /* 端点文件可能尚未写入。 */ }
    await delay(50, undefined, { signal });
  }
  return undefined;
}

export function electronWorkerArguments(port: number, profileDir: string, applicationPath?: string): string[] {
  if (applicationPath !== undefined && !isAbsolute(applicationPath)) throw new Error('Electron application path must be absolute');
  return [
    ...(applicationPath === undefined ? [] : [applicationPath]),
    `--workdsh-browser-worker-port=${port}`,
    `--workdsh-browser-worker-profile=${profileDir}`,
  ];
}

/** Start one hidden Electron instance whose CDP exposes no WorkDSH app page. */
export async function launchManagedElectron(executable: string, signal?: AbortSignal, applicationPath?: string): Promise<ManagedChromium> {
  if (!executable.trim()) throw new Error('Desktop Electron executable is required');
  signal?.throwIfAborted();
  const profileDir = await mkdtemp(join(tmpdir(), 'workdsh-electron-browser-'));
  let child: ChildProcess | undefined;
  let browser: Browser | undefined;
  let workerOutput = '';
  // 运行期 worker 崩溃 / CDP 断开时给出信号，供上层重建会话浏览器；主动 close() 不触发。
  let closing = false;
  let resolveLost: (() => void) | undefined;
  const lost = new Promise<void>(resolve => { resolveLost = resolve; });
  const markLost = (): void => { if (!closing) resolveLost?.(); };
  try {
    const port = await vacantPort();
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    // WorkDSH 定制：保留 worker 输出捕获用于启动失败诊断；应用路径位置跟随
    // upstream 的 electronWorkerArguments（位置路径在开关之前，与 DSH 0.2.1 配套）。
    child = spawn(executable, electronWorkerArguments(port, profileDir, applicationPath), { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    child.once('exit', markLost);
    child.once('error', markLost);
    const captureWorkerOutput = (chunk: Buffer): void => {
      workerOutput = `${workerOutput}${chunk.toString('utf8')}`.slice(-2_048);
    };
    child.stdout?.on('data', captureWorkerOutput);
    child.stderr?.on('data', captureWorkerOutput);
    const endpoint = await readyEndpoint(port, child, () => workerOutput, signal);
    const captureEndpoint = await readCaptureEndpoint(profileDir, signal);
    browser = await chromium.connectOverCDP(endpoint);
    browser.on('disconnected', markLost);
    const context: BrowserContext | undefined = browser.contexts()[0];
    if (!context || context.pages().length === 0) throw new Error('Electron browser worker has no page');
    const ownedWorker = child;
    const ownedBrowser = browser;
    let closePromise: Promise<void> | undefined;
    return {
      endpoint, profileDir, context,
      ...captureEndpoint === undefined ? {} : { captureEndpoint },
      lost,
      close: () => closePromise ??= (async () => {
        closing = true;
        try { await ownedBrowser.close(); }
        finally {
          try { await stopWorker(ownedWorker); }
          finally { await removeProfile(profileDir); }
        }
      })(),
    };
  } catch (error) {
    closing = true;
    try { await browser?.close(); }
    finally {
      try { if (child) await stopWorker(child); }
      finally { await removeProfile(profileDir); }
    }
    throw error;
  }
}
