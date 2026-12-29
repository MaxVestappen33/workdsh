import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-client-connection';
import type {} from '@deepseek-ai/dsh-tools';
import type {} from '@deepseek-ai/dsh-agent';
import type {} from '@deepseek-ai/dsh-attachment';
import type {} from '@deepseek-ai/dsh-system-prompt';
import { registerBrowserView } from './browser-view.js';
import { installFeedbackForwarder } from './feedback.js';
import { hostLogDirectory, installHttpLog } from './http-log.js';

/** Product diagnostics only. Feature packages are installed as separate Profile layers. */
export const name = 'workdsh-installation-probe';
export const inject = ['connection', 'tools', 'agents', 'attachments', 'systemPrompt'];

export function apply(ctx: Context): void {
  registerBrowserView(ctx);
  // 反馈上报：官方弹窗只写会话日志，这里把同一条 feedback/record 转发到后台管理接口。
  installFeedbackForwarder(ctx);
  // 出站 HTTP 日志：dev 记录全量；prod 只记失败请求（status ≥ 400 与网络错误），
  // 与载体写入的 Host 原始输出放在同一个目录，现场一次性收集即可。
  const logDirectory = hostLogDirectory();
  if (logDirectory) {
    const failuresOnly = process.env.WORKDSH_ENVIRONMENT !== 'dev';
    process.stdout.write(`[workdsh:http-log] enabled -> ${logDirectory}${failuresOnly ? ' (failures only)' : ''}\n`);
    ctx.effect(() => installHttpLog(logDirectory, { failuresOnly }), 'workdsh.http-log');
  }
  ctx.effect(() => ctx.systemPrompt.section({
    name: 'workdsh:browser-in-sidebar',
    order: ctx.systemPrompt.getSectionOrder('TOOL_REPORT'),
    text: 'For website tasks that should run in WorkDSH\'s managed sidebar browser, use the available Playwright MCP browser tools. They keep the live Agent Session page visible and operable in the right sidebar. Do not launch a separate visible system browser for an ordinary website task. Playwright MCP controls only WorkDSH\'s own managed browser and starts from a blank page; it cannot inspect or attach to a browser or page the user already has open. '
      + 'When the user refers to a page, tab, window, or application already open on their desktop (for example "当前浏览器中打开的页面", "我已打开的 Chrome/网页", or any existing external browser), use native computer control (cua_run_code) to inspect and operate that actual window. If Playwright reports only about:blank while the user refers to an already-open page, switch to CUA immediately instead of navigating or asking the user to reopen it.',
  }), 'workdsh.browser-view.prompt');
  ctx.effect(() => {
    process.stdout.write('[workdsh:probe] activated\n');
    return () => process.stdout.write('[workdsh:probe] disposed\n');
  });
}
