/**
 * 公共确认弹窗：遮罩、16px 圆角弹窗、8px 圆角按钮与黑色主按钮。
 * 本样式不放入 @layer，避免被 workdsh-business 中的旧业务规则压制。
 */
export const tongyunConfirmModalCss = `
.wd-confirm-mask{position:fixed;inset:0;z-index:10010;display:flex;justify-content:center;padding:24px;overflow:auto;background:var(--dsw-alias-bg-mask-2);animation:wd-confirm-fade-in .16s ease-out}
.wd-confirm-mask[hidden]{display:none!important}
.wd-confirm-mask[data-centered="true"]{align-items:center}
.wd-confirm-mask[data-centered="false"]{align-items:flex-start;padding-top:64px}
.wd-confirm-dialog{position:relative;box-sizing:border-box;flex:none;max-width:calc(100vw - 32px);max-height:calc(100dvh - 48px);display:flex;flex-direction:column;border:0;border-radius:16px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);box-shadow:var(--dsw-elevation-prominent);outline:none;font:14px/22px "PingFang SC","Microsoft YaHei",sans-serif;animation:wd-confirm-enter .18s cubic-bezier(.2,.8,.3,1)}
.wd-confirm-dialog *{box-sizing:border-box}
.wd-confirm-head{flex:none;padding:24px 56px 0 24px}
.wd-confirm-head[data-closable="false"]{padding-right:24px}
.wd-confirm-title{margin:0;font-size:18px;line-height:26px;font-weight:650;letter-spacing:-.01em;overflow-wrap:anywhere}
.wd-confirm-subtitle{margin:6px 0 0;color:var(--dsw-alias-label-tertiary);font-size:13px;line-height:20px;overflow-wrap:anywhere}
.wd-confirm-close{position:absolute;z-index:2;top:14px;right:14px;display:grid;place-items:center;width:32px;height:32px;padding:0;border:0;border-radius:7px;background:transparent;color:var(--dsw-alias-label-tertiary);cursor:pointer}
.wd-confirm-close:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.wd-confirm-close:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.wd-confirm-close svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round}
.wd-confirm-body{min-height:0;padding:18px 24px 0;overflow:auto;color:var(--dsw-alias-label-secondary);font:14px/22px "PingFang SC","Microsoft YaHei",sans-serif;scrollbar-width:thin;scrollbar-color:var(--dsw-alias-border-l2) transparent}
.wd-confirm-body>:first-child{margin-top:0}
.wd-confirm-body>:last-child{margin-bottom:0}
.wd-confirm-body p{margin:0 0 12px;line-height:1.7}
.wd-confirm-footer{flex:none;display:flex;flex-wrap:wrap;justify-content:flex-end;gap:10px;padding:24px 24px 20px}
.wd-confirm-dialog .wd-confirm-btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-width:68px;height:36px;padding:0 16px;border:1px solid transparent;border-radius:8px;font-family:inherit;font-size:14px;font-weight:600;line-height:1;white-space:nowrap;cursor:pointer;transition:background .14s ease,border-color .14s ease,opacity .14s ease}
.wd-confirm-dialog .wd-confirm-btn:disabled{cursor:not-allowed;opacity:.55}
.wd-confirm-dialog .wd-confirm-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.wd-confirm-dialog .wd-confirm-btn--primary{border-color:var(--dsw-alias-button-primary-fill);background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-inverted)}
.wd-confirm-dialog .wd-confirm-btn--primary:hover:not(:disabled){background:#43454a;border-color:#43454a}
.wd-confirm-dialog .wd-confirm-btn--secondary{border-color:var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.wd-confirm-dialog .wd-confirm-btn--secondary:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.wd-confirm-dialog .wd-confirm-btn--danger{border-color:var(--dsw-alias-state-error-primary);background:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-label-primary-foreground)}
.wd-confirm-dialog .wd-confirm-btn--danger:hover:not(:disabled){opacity:.88}
.wd-confirm-dialog .wd-confirm-btn--danger-outline{border-color:var(--dsw-alias-state-error-primary);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-state-error-primary)}
.wd-confirm-dialog .wd-confirm-btn--danger-outline:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger)}
.wd-confirm-spinner{width:13px;height:13px;flex:none;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;opacity:.85;animation:wd-confirm-spin .72s linear infinite}
@keyframes wd-confirm-fade-in{from{opacity:0}to{opacity:1}}
@keyframes wd-confirm-enter{from{opacity:0;transform:translateY(8px) scale(.985)}to{opacity:1;transform:translateY(0) scale(1)}}
@keyframes wd-confirm-spin{to{transform:rotate(360deg)}}
@media(prefers-reduced-motion:reduce){.wd-confirm-mask,.wd-confirm-dialog,.wd-confirm-spinner{animation:none}}
@media(max-width:640px){.wd-confirm-mask{padding:16px 12px}.wd-confirm-mask[data-centered="false"]{padding-top:28px}.wd-confirm-head{padding:20px 52px 0 18px}.wd-confirm-body{padding:16px 18px 0}.wd-confirm-footer{gap:8px;padding:20px 18px 16px}.wd-confirm-dialog .wd-confirm-btn{flex:1 1 auto;min-width:0;padding:0 12px}}
`;
