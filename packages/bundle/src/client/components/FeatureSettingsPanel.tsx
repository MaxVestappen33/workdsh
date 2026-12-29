import { useEffect, useRef, useState, type ReactNode } from 'react';

/** 官方插件页跨插件导航服务注入的打开实现；由 client 入口在服务就绪时设置。 */
let openPluginPage: (() => void) | undefined;

/** 安装 / 复位插件页跳转实现。 */
export function installPluginPageOpener(next: (() => void) | undefined): void {
  openPluginPage = next;
}

/** 设置导航中本入口的标签文本。 */
export const PLUGIN_SETTINGS_LABEL = '插件设置';

const css = `
.wd-feature-redirect{box-sizing:border-box;display:flex;align-items:center;justify-content:center;width:100%;min-height:120px;padding:24px 28px;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:20px}
.wd-feature-error{color:var(--dsw-alias-state-error-primary,#d92d20)}
`;

interface RedirectProps {
  readonly label: string;
  readonly close?: () => void;
}

/** 选中设置导航后立即关闭设置并打开官方插件页，由插件页内切换具体插件配置。 */
export function PluginSettingsRedirect({ label, close }: RedirectProps): ReactNode {
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (!openPluginPage) {
      setError('插件管理服务尚未就绪，请关闭设置后重试。');
      return;
    }
    close?.();
    // 等设置弹窗退出后再切换主面板，避免弹窗焦点/关闭逻辑打断插件页导航。
    window.setTimeout(() => { openPluginPage?.(); }, 0);
  }, [close, label]);
  return (
    <section className="wd-feature-redirect" aria-label={`正在打开${label}`}>
      <style>{css}</style>
      {error === null
        ? <span>正在打开{label}…</span>
        : <span className="wd-feature-error" role="alert">{error}</span>}
    </section>
  );
}
