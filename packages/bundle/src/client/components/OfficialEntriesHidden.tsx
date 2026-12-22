import type { ReactNode } from 'react';

/**
 * 官方没有提供移除第三方设置 tab 的 API，这里只做一层视觉隐藏：
 * - 设置 → 内置插件里 dsh-market 注册的「插件市场」tab：官方 tab 按钮 id 以 `-tab-dsh-market` 结尾。
 * 侧栏官方面板入口（如「插件」）保持显示；官方调整 DOM 后需要同步核对选择器。
 */
const css = `
[id$="-tab-dsh-market"]{display:none!important}
`;

export function OfficialEntriesHidden(): ReactNode {
  return <style>{css}</style>;
}
