import { Service, type Context } from '@deepseek-ai/cordis';

export const name = 'workdsh-plugin-tongyun-mini-assistant-setting';

/** Host half is intentionally empty: the floating-ball settings page is client-only. */
export class TongyunMiniAssistantSetting extends Service {
  constructor(ctx: Context) {
    super(ctx, 'workdshTongyunMiniAssistantSetting');
  }
}

export function apply(ctx: Context): void {
  ctx.plugin(TongyunMiniAssistantSetting);
}
