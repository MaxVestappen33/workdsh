/** 同云日期时间选择器：触发框、日历面板与时分秒列的统一样式。 */
export const tongyunDatePickerCss = `
.wd-tdp{position:relative;display:inline-flex;align-items:center;flex:0 0 auto}
.wd-tdp-trigger{box-sizing:border-box;display:inline-flex;align-items:center;width:178px;height:36px;padding:0 30px 0 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;line-height:1;text-align:left;white-space:nowrap;cursor:pointer;outline:none}
.wd-tdp-trigger[data-empty="true"]{color:var(--dsw-alias-label-tertiary)}
.wd-tdp-trigger:hover:not(:disabled){border-color:#b9c2cf}
.wd-tdp-trigger:focus-visible{border-color:#4176e6;box-shadow:0 0 0 2px #4176e633}
.wd-tdp-trigger:disabled{opacity:.5;cursor:not-allowed}
.wd-tdp-value{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wd-tdp-clear-icon{position:absolute;right:6px;top:50%;transform:translateY(-50%);display:grid;place-items:center;width:18px;height:18px;padding:0;border:0;border-radius:50%;background:transparent;color:#98a2b3;font:12px/1 sans-serif;cursor:pointer}
.wd-tdp-clear-icon:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}

.wd-tdp-panel{position:fixed;z-index:1400;box-sizing:border-box;width:540px;padding:12px 12px 0;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);box-shadow:0 18px 48px rgba(16,24,40,.22);font:13px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
.wd-tdp-main{display:flex;gap:10px}
.wd-tdp-calendar{flex:0 0 330px;width:330px}
.wd-tdp-cal-head{display:flex;align-items:center;justify-content:space-between;height:34px;margin-bottom:4px}
.wd-tdp-cal-title{font-size:13px;font-weight:650;color:var(--dsw-alias-label-primary)}
.wd-tdp-cal-nav{display:flex;align-items:center;gap:2px}
.wd-tdp-nav-btn{display:grid;place-items:center;width:26px;height:26px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:1;cursor:pointer}
.wd-tdp-nav-btn:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.wd-tdp-week,.wd-tdp-grid{display:grid;grid-template-columns:repeat(7,1fr);gap:2px}
.wd-tdp-week span{height:26px;display:grid;place-items:center;font-size:11.5px;color:var(--dsw-alias-label-tertiary)}
.wd-tdp-day{height:30px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;line-height:1;cursor:pointer}
.wd-tdp-day:hover{background:var(--dsw-alias-interactive-bg-hover)}
.wd-tdp-day[data-outside="true"]{color:var(--dsw-alias-label-tertiary);opacity:.65}
.wd-tdp-day[data-today="true"]{box-shadow:inset 0 0 0 1px #9dbcf5}
.wd-tdp-day[data-active="true"]{background:#4176e6;color:#fff;font-weight:700}
.wd-tdp-day[data-active="true"]:hover{background:#3567d4}

.wd-tdp-time{flex:1;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:6px;min-width:0;padding-left:10px;border-left:1px solid var(--dsw-alias-border-l2)}
.wd-tdp-time-col{height:216px;overflow:auto;scrollbar-width:thin;scrollbar-color:var(--dsw-alias-border-l2) transparent}
.wd-tdp-time-head{position:sticky;top:0;z-index:1;height:24px;display:grid;place-items:center;background:var(--dsw-alias-bg-layer-1);font-size:11px;color:var(--dsw-alias-label-tertiary)}
.wd-tdp-time-item{display:block;width:100%;height:26px;padding:0;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:1;cursor:pointer}
.wd-tdp-time-item:hover{background:var(--dsw-alias-interactive-bg-hover)}
.wd-tdp-time-item[data-active="true"]{background:#e8f0ff;color:#175cd3;font-weight:700}

.wd-tdp-foot{display:flex;align-items:center;gap:8px;margin-top:10px;padding:10px 0;border-top:1px solid var(--dsw-alias-border-l2)}
.wd-tdp-foot-spacer{flex:1}
.wd-tdp-link{height:30px;padding:0 10px;border:0;border-radius:7px;background:transparent;color:#175cd3;font:inherit;font-size:12px;cursor:pointer}
.wd-tdp-link:hover{background:#eff8ff}
.wd-tdp-ok{height:30px;padding:0 16px;border:1px solid #175cd3;border-radius:7px;background:#175cd3;color:#fff;font:inherit;font-size:12px;font-weight:600;cursor:pointer}
.wd-tdp-ok:hover{background:#1249a8;border-color:#1249a8}
`;
