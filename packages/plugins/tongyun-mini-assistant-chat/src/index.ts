import { Service, type Context } from '@deepseek-ai/cordis';

export const name = 'workdsh-plugin-tongyun-mini-assistant-chat';

/** Host half is intentionally empty: the floating assistant is a client-only surface. */
export class TongyunMiniAssistantChat extends Service {
  constructor(ctx: Context) {
    super(ctx, 'workdshTongyunMiniAssistantChat');
  }
}

export function apply(ctx: Context): void {
  ctx.plugin(TongyunMiniAssistantChat);
}
