/**
 * 页面截图工具：把载体提供的「枚举窗口 / 截图」能力暴露成 Agent 可调用的工具。
 * 截图前隐藏悬浮球、任务胶囊与面板，截图后恢复，因此模型拿到的图里不会出现助手浮层；
 * 窗口有多个时故意不猜，把候选标题交回去让模型询问用户。
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-attachment'
import type { ContentBlock } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-tools'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { captureWindow, CaptureUnavailableError, listWindows, readCaptureEndpoint } from './endpoint.js'
import { installPageAnalysisToolScope } from './session-scope.js'
import { registerUnifiedTools } from './unified.js'

export * from './endpoint.js'
export * from './cua.js'
export * from './chrome-debug.js'
export * from './session-scope.js'
export * from './policy.js'

export const name = 'workdsh-plugin-page-capture'

/** 只需要工具注册表和附件服务：截图本身由载体主进程完成。 */
export const inject = ['tools', 'attachments']

export function apply(ctx: Context): void {
  const endpoint = readCaptureEndpoint()

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'workdsh_list_windows',
    description: 'List the desktop windows that can be captured on this machine, each with its id, title, owning app (Chrome, Safari, Word, ...) and frontmost flag when the platform can provide them; WorkDSH own windows are excluded. The reply may also contain likelyTarget: the external window stacked directly beneath the assistant panel, i.e. the one the user was most likely looking at just before opening the panel. Always use this tool, not any other window listing tool: the computer-use tools only report a window count without ids, which makes the capture fail. When likelyTarget exists, mention it first by app and title and let the user confirm; when several windows are returned and the user has not named one, you MUST ask the user which one to analyse and list the candidates as options, including the owning app in each option. Never pick one by guessing from the title, even when one looks like a browser page.',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: { windows_json: { type: 'string', required: true } },
      },
      render: (_args, value) => [{ type: 'text', text: value.windows_json }],
    },
    async execute(_args, exec) {
      if (endpoint === undefined) throw new CaptureUnavailableError()
      const listed = await listWindows(endpoint, exec.signal)
      return { windows_json: JSON.stringify(listed) }
    },
  })), 'page-capture.windows')

  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'workdsh_capture_window',
    description: 'Capture one desktop window as an image and return it so you can see the rendered interface. Use this tool for every page or interface analysis request. Do NOT call raw cua_driver_native__* tools directly for page tasks; use the unified workdsh_* tools (workdsh_snapshot_window, workdsh_click, workdsh_type, workdsh_press_key, workdsh_scroll, workdsh_extract_page) instead. They capture only the target window\'s own content, never include our own floating panel, and keep window targeting and policy control consistent. A capture reads only that window\'s own content, so the assistant overlay never appears in the image and the user keeps working in the same window; the WorkDSH workbench window itself is a normal candidate and must be captured when the user is looking at it. With several open windows, pass window_id from workdsh_list_windows; with exactly one window it is captured automatically. Never claim what the page shows without calling this tool first.\n\n'
      + 'Page analysis contract (follow it in the same turn, without asking the user to confirm the shape of the answer):\n'
      + '1. Base every statement on the captured image or on a previous capture in this session; never invent content that is not visible.\n'
      + '2. If the image is a different page than the user is talking about, or clearly incomplete, call workdsh_list_windows and ask the user which window to use with ask_user_question, listing app plus title for each candidate. Never pick a window by guessing from its title.\n'
      + '3. When the page continues below the visible area or needs navigation/pagination, continue with the unified workdsh_* tools: workdsh_snapshot_window to inspect elements, workdsh_click/type/scroll to operate, workdsh_extract_page to read lists, and verify with a fresh snapshot after each action. Only ask the user to take over when a write action is denied or the page is blocked.\n'
      + '4. Answer the user\'s actual question in your own words, in the user language, without greetings and without mentioning tools. Do not use a fixed template or fixed section headings. When the request is as simple as 「分析一下当前页面」, pick out what matters most (what the page is, its current state, the information that is useful to the user) and explain it naturally; when the question is specific, answer only that point. Quote visible numbers, names and states as they appear; say so when something is not visible. End with one separate line 「置信度：高 / 中 / 低」 plus a short reason (image clarity, completeness).\n'
      + '5. This panel only analyses pages. If the request is unrelated (chat, coding, translation, writing documents, general research), do not perform it: reply that this is the page analysis mode and tell the user to switch to the assistant or task mode.',
    parameters: {
      window_id: {
        type: 'string',
        description: 'Window id returned by workdsh_list_windows. It must come from a window the user confirmed, or from a single-window list. Never invent or guess an id.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          text: { type: 'string', required: true },
          image_json: { type: 'string' },
        },
      },
      render: (_args, value) => {
        const blocks: ContentBlock[] = [{ type: 'text', text: value.text }]
        if (value.image_json !== undefined && value.image_json !== '') {
          try {
            blocks.push({ type: 'image', attachment: JSON.parse(value.image_json) })
          } catch {
            // 图片元数据损坏时保留文字说明，不阻断整次调用。
          }
        }
        return blocks
      },
    },
    async execute(args, exec) {
      if (endpoint === undefined) throw new CaptureUnavailableError()
      const result = await captureWindow(endpoint, args.window_id, exec.signal)
      // 图片必须走 saveImage：saveFile 只返回文件引用（无 mediaType/宽高），
      // image 块缺少这些字段时客户端会报 "Attachment object is missing."。
      const image = await ctx.attachments.saveImage({
        data: Buffer.from(result.png, 'base64'),
        mediaType: 'image/png',
        name: `window-${Date.now()}.png`,
      })
      return {
        text: `Captured window "${result.window.title}" at ${result.width}x${result.height}.`,
        image_json: JSON.stringify(image),
      }
    },
  })), 'page-capture.capture')

  registerUnifiedTools(ctx, endpoint)
  installPageAnalysisToolScope(ctx)
}
