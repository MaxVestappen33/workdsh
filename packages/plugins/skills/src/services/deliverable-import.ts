/**
 * 对话产物上架：按结果物卡片的官方动作地址（present.open?sessionId&seq&index）
 * 读取 `deliverables/presented` 事件，再用官方 `workspaceFiles` 读取真实文件。
 * 只有技能包（.zip）或 SKILL.md 提供上架申请入口；暂存复用导入预检链路。
 */
import { basename, isAbsolute, resolve } from 'node:path';
import type { Context } from '@deepseek-ai/cordis';
import type { SkillDeliverableInfo } from '../shared.js';

const maximumImportBytes = 50 * 1024 * 1024;
// workspaceFiles.readBytes 的分块上限来自 maxBytes（默认 2 MiB），按 1 MiB 读取兼容默认配置。
const readChunkBytes = 1024 * 1024;
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/u;

interface PresentedCoordinates {
  readonly sessionId: string;
  readonly seq: number;
  readonly index: number;
}

interface SessionQueryLike {
  readEvent(request: { sessionId: string; seq: number; before?: number; after?: number }, signal?: AbortSignal): Promise<{
    session: { cwd?: string };
    target: { type: string; data: unknown };
  }>;
}

interface WorkspaceFileScopeLike {
  readonly roots: readonly {
    readonly host: { readonly kind: string };
    readonly rootDir: string;
  }[];
}

interface WorkspaceFilesLike {
  scopeOf(sessionId: string, signal?: AbortSignal): Promise<WorkspaceFileScopeLike | undefined>;
  stat(scope: WorkspaceFileScopeLike, location: { path: string }, signal: AbortSignal): Promise<{ absolutePath: string; version: string; bytes?: number }>;
  readBytes(scope: WorkspaceFileScopeLike, location: { path: string }, options: { range?: { offset?: number; length?: number } }, signal: AbortSignal): Promise<{
    absolutePath: string; version: string; bytes?: number; offset: number; data: Uint8Array; eof: boolean;
  }>;
}

interface ResolvedDeliverable {
  readonly files: WorkspaceFilesLike;
  readonly scope: WorkspaceFileScopeLike;
  readonly absolutePath: string;
  readonly name: string;
  readonly version: string;
  readonly size: number | undefined;
}

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const text = (value: unknown): string | undefined => typeof value === 'string' && value.trim() ? value.trim() : undefined;

function nonNegativeInteger(value: string | null): number | undefined {
  if (value === null || !/^\d{1,12}$/u.test(value)) return undefined;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

/** 只接受 present.open 与合法坐标，其余一律拒绝，避免把任意 URL 当成文件来源。 */
export function parsePresentedActionUrl(value: unknown): PresentedCoordinates | undefined {
  if (typeof value !== 'string' || !value.trim() || value.length > 2048) return undefined;
  let url: URL;
  try { url = new URL(value, 'http://workdsh.invalid'); } catch { return undefined; }
  if (!/\/present\.open$/u.test(url.pathname)) return undefined;
  const sessionId = url.searchParams.get('sessionId') ?? '';
  if (!SESSION_ID.test(sessionId)) return undefined;
  const seq = nonNegativeInteger(url.searchParams.get('seq'));
  const index = nonNegativeInteger(url.searchParams.get('index'));
  if (seq === undefined || index === undefined) return undefined;
  return { sessionId, seq, index };
}

/** 文件名判定：.zip 视为技能包候选，SKILL.md 为单文件技能文档。 */
export function deliverableKindOf(name: string): SkillDeliverableInfo['kind'] {
  const lower = basename(name).toLowerCase();
  if (lower.endsWith('.zip')) return 'zip';
  if (lower === 'skill.md') return 'markdown';
  return 'other';
}

async function resolveDeliverable(ctx: Context, actionUrl: unknown, signal: AbortSignal): Promise<ResolvedDeliverable> {
  const coordinates = parsePresentedActionUrl(actionUrl);
  if (!coordinates) throw new Error('skill/invalid-request');
  const query = ctx.reflect.get('sessionQuery') as SessionQueryLike | undefined;
  const files = ctx.reflect.get('workspaceFiles') as WorkspaceFilesLike | undefined;
  if (!query || !files) throw new Error('skill/deliverable-unavailable');
  const eventWindow = await query.readEvent({
    sessionId: coordinates.sessionId,
    seq: coordinates.seq,
    before: 0,
    after: 0,
  }, signal);
  if (eventWindow.target.type !== 'deliverables/presented') throw new Error('skill/deliverable-not-found');
  const data = record(eventWindow.target.data);
  const list = Array.isArray(data?.files) ? data.files : [];
  const entry = record(list[coordinates.index]);
  const path = text(entry?.path);
  if (!path) throw new Error('skill/deliverable-not-found');
  const scope = await files.scopeOf(coordinates.sessionId, signal);
  if (!scope) throw new Error('skill/deliverable-unavailable');
  const locals = scope.roots.filter(root => root.host.kind === 'local');
  const local = locals[0];
  if (!local) throw new Error('skill/deliverable-unavailable');
  if (locals.length > 1 && !isAbsolute(path)) throw new Error('skill/deliverable-unavailable');
  const stat = await files.stat(scope, { path: resolve(local.rootDir, path) }, signal);
  return {
    files, scope, absolutePath: stat.absolutePath,
    name: basename(stat.absolutePath), version: stat.version, size: stat.bytes,
  };
}

async function readDeliverableBytes(target: ResolvedDeliverable, signal: AbortSignal): Promise<Uint8Array> {
  if (target.size !== undefined && target.size > maximumImportBytes) throw new Error('skill/import-too-large');
  const parts: Uint8Array[] = [];
  let offset = 0;
  for (;;) {
    signal.throwIfAborted();
    const chunk = await target.files.readBytes(target.scope, { path: target.absolutePath }, { range: { offset, length: readChunkBytes } }, signal);
    if (chunk.version !== target.version) throw new Error('skill/deliverable-changed');
    if (!chunk.data.byteLength) {
      if (chunk.eof) break;
      throw new Error('skill/deliverable-changed');
    }
    offset += chunk.data.byteLength;
    if (offset > maximumImportBytes) throw new Error('skill/import-too-large');
    parts.push(chunk.data);
    if (chunk.eof) break;
  }
  if (!offset) throw new Error('skill/import-empty');
  const bytes = new Uint8Array(offset);
  let cursor = 0;
  for (const part of parts) { bytes.set(part, cursor); cursor += part.byteLength; }
  return bytes;
}

/** 产物文件名与可上架判定：仅技能包（.zip）或 SKILL.md 返回 eligible。 */
export async function inspectDeliverable(ctx: Context, actionUrl: unknown, signal: AbortSignal): Promise<SkillDeliverableInfo> {
  const target = await resolveDeliverable(ctx, actionUrl, signal);
  const kind = deliverableKindOf(target.name);
  return { name: target.name, kind, eligible: kind !== 'other' };
}

/**
 * 读取产物原始字节交给渲染层：渲染层拿到 File 后调用上架弹窗的上传功能
 * （与手动选择文件同一上传链路），提交时再由宿主上传到后台文件服务（MinIO）。
 * 只允许技能包（.zip）或 SKILL.md，避免任意工作区文件被下载。
 */
export async function readDeliverableFile(
  ctx: Context,
  actionUrl: unknown,
  signal: AbortSignal,
): Promise<{ readonly name: string; readonly bytes: Uint8Array }> {
  const target = await resolveDeliverable(ctx, actionUrl, signal);
  if (deliverableKindOf(target.name) === 'other') throw new Error('skill/import-file-type');
  const bytes = await readDeliverableBytes(target, signal);
  return { name: target.name, bytes };
}
