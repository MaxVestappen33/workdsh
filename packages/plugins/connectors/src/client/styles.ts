import { controlsCss, modalCss, tongyunConfirmModalCss } from 'workdsh-ui';
const dialogCss = `${modalCss}\n${tongyunConfirmModalCss}`;

export const connectorCss = `${dialogCss}
@layer workdsh-business {

/* ------------------------------------------------------------ 面板骨架 */
.wd-connectors{overflow:auto;box-sizing:border-box}
.wd-connectors{height:100%;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:14px/22px "PingFang SC","Microsoft YaHei",sans-serif;padding:24px}
.wd-connectors *{box-sizing:border-box}
.wd-connectors button,.wd-connectors input,.wd-connectors select,.wd-connectors textarea{font:inherit;color:inherit}
.wd-connectors button{cursor:pointer}
.wd-connectors button:disabled{cursor:not-allowed}
.wd-connectors button:disabled{opacity:.55}
.wd-connectors .nav-toggle{display:none}
.wd-connectors :focus-visible,.connector-detail-dialog :focus-visible,.connector-config-dialog :focus-visible{outline-offset:3px}
.wd-connectors :focus-visible,.connector-detail-dialog :focus-visible,.connector-config-dialog :focus-visible{outline:2px solid var(--dsw-alias-brand-primary)}

/* --------------------------------------------------- 顶部操作区（能力中心 Tab） */
.wd-connectors .cap-header{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:26px}
.wd-connectors .cap-tab{display:flex;align-items:center;gap:7px;min-height:36px;padding:6px 12px}
.wd-connectors .cap-tab{border:0;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.wd-connectors .cap-tab:hover:not(:disabled),.wd-connectors .cap-tab.active{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.wd-connectors .cap-tab.active{font-weight:500}
.wd-connectors .cap-tab:disabled{color:var(--dsw-alias-label-tertiary)}
.wd-connectors .cap-tab svg{color:var(--dsw-alias-label-tertiary)}
.wd-connectors .cap-tab.active svg{color:var(--dsw-alias-label-primary)}
.wd-connectors .head-tools{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-left:auto}
.wd-connectors .search{width:250px;min-width:150px}
.wd-connectors .secondary.active{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}

/* ------------------------------------------------------------ 标题与二级 Tab */
.wd-connectors .section-head{display:flex;align-items:baseline;gap:14px;padding-bottom:14px;border-bottom:1px solid var(--dsw-alias-border-l2)}
.wd-connectors .section-head h1{margin:0}
.wd-connectors .section-head h1{font-size:25px;line-height:34px;font-weight:600}
.wd-connectors .head-meta{margin-left:auto;color:var(--dsw-alias-label-tertiary);font-size:12px}
.wd-connectors .source-tabs{display:flex;gap:26px;margin:0 0 18px;border-bottom:1px solid var(--dsw-alias-border-l2)}
.wd-connectors .source-tabs.mine-subtabs{gap:20px;margin-top:-6px;margin-bottom:14px}
.wd-connectors .source-tabs.mine-subtabs button{padding:8px 2px;font-size:13px}
.wd-connectors .listing-toolbar{display:flex;align-items:center;gap:12px;margin:0 0 18px;min-height:36px}
.wd-connectors .listing-status-filter{display:flex;align-items:center;gap:12px;font-size:13px;color:var(--dsw-alias-label-secondary)}
/* 审批状态筛选：与上架表单 scene-select 同口径的浮层下拉。 */
.wd-connectors .listing-status-filter .scene-select{position:relative;z-index:1;min-width:160px}
.wd-connectors .listing-status-filter .scene-select:has(.scene-panel){z-index:40}
.wd-connectors .listing-status-filter .scene-trigger{display:flex;align-items:center;gap:8px;width:100%;min-height:32px;padding:4px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:6px;background:var(--dsw-alias-bg-layer-1);text-align:left;font:inherit;color:var(--dsw-alias-label-primary)}
.wd-connectors .listing-status-filter .scene-trigger span:first-child{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wd-connectors .listing-status-filter .scene-trigger svg{flex:none;color:var(--dsw-alias-label-tertiary);transition:transform .12s ease}
.wd-connectors .listing-status-filter .scene-trigger.open svg{transform:rotate(180deg)}
.wd-connectors .listing-status-filter .scene-panel{position:absolute;left:0;right:0;top:calc(100% + 4px);z-index:1;max-height:min(280px,40vh);overflow:auto;padding:8px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1);box-shadow:0 10px 28px color-mix(in srgb,var(--dsw-alias-label-primary) 14%,transparent)}
.wd-connectors .listing-status-filter .scene-option{display:flex;align-items:center;width:100%;min-height:32px;padding:0 8px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-primary);font-size:13px;text-align:left;cursor:pointer}
.wd-connectors .listing-status-filter .scene-option:hover{background:var(--dsw-alias-interactive-bg-hover)}
.wd-connectors .listing-status-filter .scene-option.selected{background:color-mix(in srgb,var(--dsw-alias-brand-primary) 12%,transparent);color:var(--dsw-alias-brand-text);font-weight:600}
.wd-connectors .source-tabs button{display:inline-flex;align-items:center;gap:6px;padding:11px 2px;margin-bottom:-1px}
.wd-connectors .source-tabs button{border:0;border-bottom:2px solid transparent;border-radius:0;background:transparent;color:var(--dsw-alias-label-secondary)}
.wd-connectors .source-tabs button:hover{color:var(--dsw-alias-label-primary)}
.wd-connectors .source-tabs button.active{border-bottom-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-label-primary);font-weight:600}
/* 数量徽标：浅灰胶囊 + 与标题齐平的数字，紧贴标题（参考设计稿的「模型 125」样式）。 */
.wd-connectors .source-tabs .count{display:inline-grid;place-items:center;min-width:28px;height:22px;padding:0 9px}
.wd-connectors .source-tabs .count{border-radius:999px;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary);font-size:14px;font-style:normal;font-weight:600;line-height:1;font-variant-numeric:tabular-nums}
.wd-connectors .source-tabs button:hover .count{color:var(--dsw-alias-label-primary)}
.wd-connectors .source-tabs button.active .count{color:var(--dsw-alias-label-primary)}

/* ------------------------------------------------- 分类胶囊栏 + 「更多」浮层 */
.wd-connectors .category-bar{position:relative;display:flex;align-items:center;gap:7px;margin:0 0 18px;min-width:0}
.wd-connectors .category-tabs{display:flex;gap:4px;min-width:0}
/* 胶囊尺寸与圆角：参考设计稿的分类标签（圆角矩形，不是全圆角）。 */
.wd-connectors .category-tabs button[data-category],.wd-connectors .more-btn{padding:6px 12px;border:0;border-radius:9px}
.wd-connectors .category-tabs button[data-category],.wd-connectors .more-btn{background:transparent;color:var(--dsw-alias-label-secondary);white-space:nowrap}
/* 选中＝与悬浮一致的浅灰圆角底 + 深色加粗，未选中＝无底色灰字。
   注意：选中底色必须用 interactive-bg-hover，bg-layer-3 在本主题下几乎与页面底色一致，看不出选中。 */
.wd-connectors .category-tabs button[data-category]:hover,.wd-connectors .more-btn:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.wd-connectors .category-tabs button[data-category].active{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);font-weight:600}
.wd-connectors .category-tabs button[hidden],.wd-connectors .more-wrap[hidden],.wd-connectors .more-panel[hidden]{display:none}
.wd-connectors .more-wrap{position:relative;flex:none;display:inline-flex}
.wd-connectors .more-btn{display:inline-flex;align-items:center;gap:5px}
/* 「更多」上的计数＝被折叠且已选中的分类数量，避免选中项被折叠后看不见。 */
.wd-connectors .more-btn .more-count{display:inline-grid;place-items:center;min-width:16px;height:16px;padding:0 5px;border-radius:999px;background:var(--dsw-alias-brand-primary);color:#fff;font-size:11px;font-style:normal;font-weight:600;line-height:1}
.wd-connectors .more-btn .chev{display:inline-flex;transition:transform .12s ease}
.wd-connectors .more-btn.open .chev{transform:rotate(180deg)}
.wd-connectors .more-panel{position:absolute;top:calc(100% + 8px);right:0;z-index:30;min-width:168px;padding:8px}
.wd-connectors .more-panel{border:1px solid var(--dsw-alias-border-l2);border-radius:14px;background:var(--dsw-alias-bg-layer-2);box-shadow:var(--dsw-elevation-panel)}
.wd-connectors .more-panel button{display:block;width:100%;padding:9px 12px;text-align:left;white-space:nowrap}
.wd-connectors .more-panel button{border:0;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary)}
.wd-connectors .more-panel button:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.wd-connectors .more-panel button.active{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);font-weight:600}

/* ------------------------------------------------------------ 批量操作条与提示 */
.wd-connectors .batch-bar{display:flex;align-items:center;justify-content:flex-end;gap:8px;margin:0 0 16px;padding:10px 12px}
.wd-connectors .batch-bar{border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-1)}
.wd-connectors .batch-bar span{margin-right:auto;color:var(--dsw-alias-label-secondary)}
.wd-connectors .error,.connector-config-dialog .error,.connector-detail-dialog .error{margin:0 0 14px;color:#ff746c}
.wd-connectors .error button{margin-left:10px}
.wd-connectors .notice{margin:0 0 14px;color:#55ce63}
.wd-connectors .muted{color:var(--dsw-alias-label-tertiary)}

/* ------------------------------------------------------------ 卡片网格与卡片 */
.wd-connectors .grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:22px}
.wd-connectors .card{position:relative;display:flex;flex-direction:column;min-width:0;min-height:148px;padding:14px;text-align:left;cursor:pointer}
.wd-connectors .card{border:1px solid var(--dsw-alias-border-l2);border-radius:18px;background:var(--dsw-alias-bg-layer-2);transition:border-color .12s ease,background .12s ease}
.wd-connectors .card:hover{border-color:var(--dsw-alias-border-l2);background:var(--dsw-alias-interactive-bg-hover)}
.wd-connectors .card.is-off{opacity:.58}
.wd-connectors .card.is-selected{border-color:var(--dsw-alias-brand-primary)}
.wd-connectors .card-top{display:flex;align-items:center;gap:14px;min-width:0}
.wd-connectors .card-open{display:flex;align-items:center;gap:14px;flex:1;min-width:0;padding:0;text-align:left}
.wd-connectors .card-open{border:0;background:transparent;color:inherit}
.wd-connectors .card-open:hover{background:transparent}
.wd-connectors .mark{flex:none;display:grid;place-items:center;width:46px;height:46px;border-radius:13px;color:#fff;font-size:19px;font-weight:700}
.wd-connectors .mark{overflow:hidden}
.wd-connectors .mark img{width:100%;height:100%;object-fit:cover;border-radius:inherit}
.wd-connectors .mark.fallback{background:linear-gradient(145deg,#146c7c,#11b7c8);color:#eafcff}
.wd-connectors .mark.large{width:48px;height:48px;border-radius:13px;font-size:20px}
.wd-connectors .card-title{display:flex;flex-direction:column;gap:3px;min-width:0}
.wd-connectors .card-title strong{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wd-connectors .card-title strong{font-size:16px;font-weight:600}
.wd-connectors .card-title small{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wd-connectors .card-title small{color:var(--dsw-alias-label-tertiary);font-size:11px}
.wd-connectors .card-title small.tag{color:var(--dsw-alias-label-secondary);font-size:12px}
.wd-connectors .card-desc{overflow:hidden;margin:8px 0 0;height:42px;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:21px}
.wd-connectors .card-desc{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.wd-connectors .card-foot{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:auto;padding-top:10px}
.wd-connectors .card-foot{color:var(--dsw-alias-label-tertiary);font-size:12px}
.wd-connectors .card-error{overflow:hidden;margin:8px 0 0;color:#ff746c;font-size:12px;line-height:18px}
.wd-connectors .card-error{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.wd-connectors .status-line{display:flex;align-items:center;gap:7px;color:var(--dsw-alias-label-tertiary)}
.wd-connectors .dot,.connector-detail-dialog .dot{flex:none;width:8px;height:8px;border-radius:50%;background:var(--dsw-alias-label-dimmed)}
.wd-connectors .dot.ready,.connector-detail-dialog .dot.ready{background:#55ce63;box-shadow:0 0 0 3px #55ce6329}
.wd-connectors .dot.offline,.connector-detail-dialog .dot.offline{background:#ff746c}
.wd-connectors .dot.discovering,.connector-detail-dialog .dot.discovering{background:#efb44f;animation:wd-connector-pulse 1s ease-in-out infinite}
@keyframes wd-connector-pulse{50%{opacity:.35}}

/* ------------------------------------------------------------ 开关与卡片操作 */
.wd-connectors .switch,.connector-detail-dialog .switch{flex:none;width:34px;height:20px;min-height:20px;padding:2px}
.wd-connectors .switch,.connector-detail-dialog .switch{border:0;border-radius:999px;background:var(--dsw-alias-interactive-bg-hover)}
.wd-connectors .switch::after,.connector-detail-dialog .switch::after{content:"";display:block;width:16px;height:16px;border-radius:50%;background:#fff;transition:margin .15s ease}
.wd-connectors .switch[aria-checked="true"],.connector-detail-dialog .switch[aria-checked="true"]{background:#1fc9ad}
.wd-connectors .switch[aria-checked="true"]::after,.connector-detail-dialog .switch[aria-checked="true"]::after{margin-left:14px}
.wd-connectors .card-delete{flex:none;display:grid;place-items:center;width:30px;height:30px;padding:0}
.wd-connectors .card-delete{border:1px solid transparent;border-radius:8px;background:transparent;color:var(--dsw-alias-label-tertiary)}
.wd-connectors .card-delete:hover:not(:disabled){background:var(--dsw-alias-bg-layer-1);color:#ff746c}
.wd-connectors .card-delete svg{width:16px;height:16px}
.wd-connectors .batch-check{flex:none;display:grid;place-items:center;width:24px;height:24px;padding:0}
.wd-connectors .batch-check{border:1px solid var(--dsw-alias-border-l2);border-radius:50%;background:var(--dsw-alias-bg-layer-1);color:transparent;font-size:13px;font-weight:700}
.wd-connectors .batch-check[aria-checked="true"]{background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary);color:#fff}

/* ------------------------------------------------------------ 市场卡片 */
.wd-connectors .stats{display:flex;align-items:center;gap:14px;margin-top:auto;padding-top:10px}
.wd-connectors .stats{color:var(--dsw-alias-label-tertiary);font-size:12px}
.wd-connectors .stat{display:flex;align-items:center;gap:5px;white-space:nowrap}
.wd-connectors .stat svg{width:15px;height:15px}
.wd-connectors .plus{display:grid;place-items:center;width:30px;height:30px;padding:0}
.wd-connectors .plus{border:0;border-radius:9px;background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-primary)}
.wd-connectors .plus:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.wd-connectors .plus.installing{cursor:default}
/* 转圈指示器：安装加号与启停开关的加载态共用。 */
.wd-connectors .spinner{width:15px;height:15px;border-radius:50%}
.wd-connectors .spinner{border:2px solid var(--dsw-alias-border-l2);border-top-color:var(--dsw-alias-brand-primary);animation:wd-connector-spin .7s linear infinite}
@keyframes wd-connector-spin{to{transform:rotate(360deg)}}
/* 开关槽位：启停期间原地显示加载态，保持开关所在位置不跳动。 */
.wd-connectors .switch-loading{flex:none;display:grid;place-items:center;width:34px;height:34px}
.wd-connectors .auth-reason{display:block;overflow:hidden;margin:8px 0 0;color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px;text-overflow:ellipsis;white-space:nowrap}
.wd-connectors .card p.auth-reason{color:var(--dsw-alias-label-tertiary);white-space:normal;text-overflow:unset}
.wd-connectors .market-foot{display:flex;justify-content:center;padding:22px 0 6px;color:var(--dsw-alias-label-tertiary);font-size:12px}
/* 列表/卡片区：覆盖层只罩这一块，顶部页签与筛选保持可点。 */
.wd-connectors .panel-content{position:relative;min-height:120px}

/* ------------------------------------------------------------ 安装进度条 */
.wd-connectors .install-bar,.connector-detail-dialog .install-bar{position:relative;overflow:hidden;height:3px;margin-top:10px}
.wd-connectors .install-bar,.connector-detail-dialog .install-bar{border-radius:999px;background:var(--dsw-alias-bg-layer-3)}
.wd-connectors .install-bar-fill,.connector-detail-dialog .install-bar-fill{position:absolute;top:0;bottom:0;left:0;width:40%}
.wd-connectors .install-bar-fill,.connector-detail-dialog .install-bar-fill{border-radius:999px;background:var(--dsw-alias-brand-primary);animation:wd-connector-install 1.2s ease-in-out infinite}
@keyframes wd-connector-install{0%{transform:translateX(-110%)}100%{transform:translateX(260%)}}
.connector-detail-dialog .install-bar{margin:0 0 16px;flex:none}
.wd-connectors .empty{padding:64px 20px;text-align:center;color:var(--dsw-alias-label-tertiary)}
.wd-connectors .empty strong{display:block;margin-bottom:6px}
.wd-connectors .empty strong{color:var(--dsw-alias-label-secondary);font-size:16px}
.wd-connectors .empty .empty-text{display:block;font-size:14px;font-weight:400;color:var(--dsw-alias-label-tertiary)}

/* ------------------------------------------------------------ 详情弹窗 */
/* 弹窗自身不滚动：上方信息区（图标、标题、说明、指标）固定，只有下方工具清单滚动，
   工具很多时也不会把标题滚到看不见。 */
.wd-dialog.connector-detail-dialog{width:min(820px,calc(100vw - 40px))}
.wd-dialog.connector-detail-dialog{display:flex;flex-direction:column;overflow:hidden}
.connector-detail-dialog{padding:24px}
.connector-detail-dialog .detail-hero{display:grid;grid-template-columns:48px minmax(0,1fr) auto;gap:16px;align-items:center;flex:none}
.connector-detail-dialog .detail-hero{padding-right:52px}
.connector-detail-dialog .detail-title{min-width:0}
.connector-detail-dialog .detail-title h1{margin:0 0 4px}
.connector-detail-dialog .detail-title h1{font-size:20px;overflow-wrap:anywhere}
.connector-detail-dialog .detail-actions{display:flex;align-items:center;gap:9px}
.connector-detail-dialog .detail-summary{margin:20px 0;flex:none}
.connector-detail-dialog .detail-summary{color:var(--dsw-alias-label-secondary)}
/* flex-basis 必须留 auto：弹窗高度是内容撑开的，basis 为 0 会让指标区拿不到高度、
   内容直接溢出。留 auto 才能在超出 max-height 时把多余高度压给工具清单去滚动。 */
.connector-detail-dialog .metrics{display:flex;flex-direction:column;flex:1 1 auto;min-height:0;gap:12px;padding:16px}
.connector-detail-dialog .metrics{border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-2)}
.connector-detail-dialog .metric-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:12px;flex:none}
.connector-detail-dialog .metric small{display:block}
.connector-detail-dialog .metric small{color:var(--dsw-alias-label-tertiary);font-size:12px}
.connector-detail-dialog .metric strong{font-size:15px}
/* 工具清单：表头固定，只有 tool-list-body 滚动，工具很多时「共 N 个」也不动。 */
.connector-detail-dialog .tool-list{display:flex;flex-direction:column;flex:1;min-height:0;overflow:hidden;padding:14px;border-radius:8px}
.connector-detail-dialog .tool-list{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-tertiary);font-size:13px}
.connector-detail-dialog .tool-list-body{flex:1;min-height:0;overflow:auto;scrollbar-width:thin;scrollbar-color:var(--dsw-alias-border-l2) transparent}
.connector-detail-dialog .tool-list-head{flex:none;display:flex;align-items:center;justify-content:space-between;margin-bottom:8px}
.connector-detail-dialog .tool-list-head{color:var(--dsw-alias-label-secondary);font-weight:500}
.connector-detail-dialog .tool-list-head .muted{color:var(--dsw-alias-label-tertiary);font-weight:400}
.connector-detail-dialog .tool-item{padding:12px 0;border-top:1px solid var(--dsw-alias-border-l2)}
/* 未授权工具：整条置灰但保留可读性，模型侧已隐藏，界面只做解释。 */
.connector-detail-dialog .tool-item.is-denied{opacity:.55}
.connector-detail-dialog .tool-item.is-denied code{color:var(--dsw-alias-label-tertiary)}
.connector-detail-dialog .tool-tag.denied{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-tertiary)}
.connector-detail-dialog .tool-item:first-of-type{border-top:0}
.connector-detail-dialog .tool-item-top{display:flex;align-items:baseline;gap:8px}
/* 工具序号：与工具名同色（正文色），固定窄列宽，等宽数字避免工具名左右错位。 */
.connector-detail-dialog .tool-index{flex:none;min-width:16px;color:var(--dsw-alias-label-primary);font-style:normal;font-variant-numeric:tabular-nums}
.connector-detail-dialog .tool-item code{margin:0;overflow-wrap:anywhere}
.connector-detail-dialog .tool-item code,.connector-detail-dialog code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--dsw-alias-label-primary)}
.connector-detail-dialog .tool-tag{margin-left:auto;padding:1px 8px;border-radius:999px}
.connector-detail-dialog .tool-tag{background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-label-secondary);font-size:11px}
.connector-detail-dialog .tool-item p{margin:6px 0 0;color:var(--dsw-alias-label-secondary)}
.connector-detail-dialog .tool-item small{display:block;margin-top:4px}
.connector-detail-dialog .tool-item small,.connector-detail-dialog .tool-empty{margin-top:6px;color:var(--dsw-alias-label-tertiary);font-size:12px}
.connector-detail-dialog .tool-empty{margin:12px 0 0}
.connector-detail-dialog .error{flex:none}
.connector-detail-dialog .hint{flex:none;margin:0 0 14px;color:var(--dsw-alias-label-tertiary)}
.connector-detail-dialog .danger,.connector-config-dialog .danger{color:#ff8f89}
/* 市场详情的「已安装」：与卡片上的已安装胶囊同色，和可点击的「安装」区分开。 */
.connector-detail-dialog .installed-action{color:#55ce63}

/* ------------------------------------------------------------ 表单与确认弹窗 */
.wd-dialog.connector-config-dialog{width:min(680px,calc(100vw - 32px))}
.connector-config-dialog{padding:24px}
.connector-config-dialog h1{margin:0}
.connector-config-dialog h1{padding-right:44px;font-size:20px}
.connector-config-dialog p{color:var(--dsw-alias-label-tertiary)}
.connector-config-dialog .connector-form{display:grid;grid-template-columns:1fr 1fr;gap:14px;margin-top:20px}
.connector-config-dialog label{display:grid;gap:6px}
.connector-config-dialog label{color:var(--dsw-alias-label-tertiary);font-size:12px}
.connector-config-dialog label.wide,.connector-config-dialog .wide{grid-column:1/-1}
.connector-config-dialog :is(input,.wd-form-input),.connector-config-dialog select,.connector-config-dialog textarea{width:100%}
.connector-config-dialog input,.connector-config-dialog select,.connector-config-dialog textarea{padding:10px 12px}
.connector-config-dialog input,.connector-config-dialog select,.connector-config-dialog textarea{border:1px solid var(--dsw-alias-border-l2);border-radius:9px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:14px/20px inherit}
.connector-config-dialog textarea{min-height:88px;resize:vertical;font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.connector-config-dialog .form-note{padding:11px 13px;border-radius:9px}
.connector-config-dialog .form-note{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-tertiary);font-size:12px}
.connector-config-dialog .form-actions{display:flex;justify-content:flex-end;gap:9px;margin-top:20px}
.connector-config-dialog .form-actions.wide{margin-top:4px}

/* ------------------------------------------------------------ 筛选栏与计数行（与技能市场一致） */
.wd-connectors .skill-filters{display:flex;flex-wrap:wrap;align-items:center;gap:10px 18px;margin:0 0 14px;min-width:0;max-width:100%}
.wd-connectors .filter-group{display:flex;align-items:center;gap:7px;min-width:0;max-width:100%;flex:0 1 auto}
.wd-connectors .filter-group.builtin-filter{flex:none}
.wd-connectors .filter-group.scenes-filter{flex:1 1 260px;min-width:0}
.wd-connectors .filter-label{flex:none;font-size:13px;font-weight:600;color:var(--dsw-alias-label-secondary)}
.wd-connectors .skill-filters .category-bar{margin:0;min-width:0;gap:5px}
.wd-connectors .skill-filters .category-tabs{gap:2px}
.wd-connectors .skill-filters .category-tabs button[data-category],.wd-connectors .skill-filters .more-btn{min-height:28px;padding:3px 9px;font-size:13px;line-height:20px;border-radius:7px}
.wd-connectors .filter-group.scenes-filter .category-bar{flex:1}
.wd-connectors .counts{margin:0 0 14px;font-size:12px}

/* ------------------------------------------------------------ 市场卡片：徽标组 + 底部操作区（与技能市场同构） */
.wd-connectors .market-card .card-open{flex:none;width:100%;align-items:flex-start}
.wd-connectors .market-card .card-title{flex:1}
.wd-connectors .card-title small.market-slug{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;line-height:16px;color:var(--dsw-alias-label-primary)}
/* 业务场景固定一行、从卡片左侧起排；没有场景时保留同高空白行，保证各卡片逐行对齐。 */
.wd-connectors .market-card>.tag{display:block;overflow:hidden;height:18px;margin:8px 0 0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;text-overflow:ellipsis;white-space:nowrap}
.wd-connectors .market-card>.tag.is-empty{visibility:hidden}
/* 统计行：蓝色标签 + 数字，替代原来的图标行。 */
.wd-connectors .market-stats-tags{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:8px}
.wd-connectors .stat-tag{display:inline-flex;align-items:center;height:20px;padding:0 6px;border:1px solid #91caff;border-radius:4px;background:#e6f4ff;color:#0958d9;font-size:12px;line-height:18px;white-space:nowrap}
/* 底部两行：第一行状态标签靠左，第二行操作按钮靠右。 */
.wd-connectors .market-card-foot{display:flex;flex-direction:column;align-items:stretch;gap:8px;margin-top:auto;padding-top:10px}
.wd-connectors .market-card-tags{display:flex;flex-wrap:nowrap;align-items:center;gap:6px;min-width:0;overflow:hidden}
.wd-connectors .market-card-actions{display:flex;flex-wrap:wrap;align-items:center;justify-content:flex-end;gap:8px}
.wd-connectors .market-action{display:inline-flex;align-items:center;justify-content:center;flex:none;min-height:28px;height:28px;padding:0 12px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-size:13px;line-height:26px;white-space:nowrap;cursor:pointer}
.wd-connectors .market-action:hover:not(:disabled){background:var(--dsw-alias-bg-layer-3)}
.wd-connectors .market-action:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.wd-connectors .market-action:disabled{opacity:.45;cursor:not-allowed}
.wd-connectors .market-action.primary{border-color:var(--dsw-alias-border-l2);background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-inverted);font-weight:600}
.wd-connectors .market-action.primary:hover:not(:disabled){border-color:var(--dsw-alias-border-l2);background:#43454a;color:var(--dsw-alias-label-primary-inverted)}
.wd-connectors .market-action.danger{border-color:#800000;background:#800000;color:#fff;font-weight:600}
.wd-connectors .market-action.danger:hover:not(:disabled){border-color:#800000;background:#800000;color:#fff;opacity:.88}
/* 状态标签统一由 workdsh-ui 的 TongyunTagSingle 渲染。 */
/* 本地卡片复用同一套标签与操作区，但只有未授权时才出现。 */
.wd-connectors .card .market-card-foot .market-action{height:26px;min-height:26px;line-height:24px;font-size:12px}
/* 本地卡片版式与市场卡片一致：场景行 → 描述两行 → 标签行 → 状态行 → 操作行。 */
.wd-connectors .local-card>.tag{display:block;overflow:hidden;height:18px;margin:8px 0 0;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;text-overflow:ellipsis;white-space:nowrap}
.wd-connectors .local-card>.tag.is-empty{visibility:hidden}
.wd-connectors .local-card>.market-card-tags{margin-top:8px}
/* 状态行由 card-foot 的 margin-top:auto 顶到底部，操作行固定在其下方。 */
.wd-connectors .local-card>.market-card-actions{padding-top:10px}
.wd-connectors .local-card .market-action{height:26px;min-height:26px;line-height:24px;font-size:12px}
.wd-connectors .empty span.muted{display:block;margin-top:4px;font-size:13px}

/* ------------------------------------------------------------ 窄屏 */
@media(max-width:1400px){.wd-connectors .grid{grid-template-columns:repeat(3,minmax(0,1fr))}}
@media(max-width:1100px){.wd-connectors .grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:900px){.wd-connectors .head-tools{width:100%;margin-left:0}
.wd-connectors .search{flex:1;width:100%}
.connector-detail-dialog .metric-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
.connector-detail-dialog .detail-hero{grid-template-columns:48px minmax(0,1fr)}
.connector-detail-dialog .detail-actions{grid-column:1/-1}}
@media(max-width:620px){.wd-connectors{padding:16px}
.wd-connectors .nav-toggle{display:block}
.wd-connectors .grid{grid-template-columns:1fr}
.connector-config-dialog .connector-form{grid-template-columns:1fr}
.connector-detail-dialog{padding:24px 20px}}



}
${controlsCss}
`;

/** MCP 上架申请弹窗与「我的申请」台账样式：沿用技能上架弹窗结构，类名改为 connector-listing-dialog。 */
export const connectorsListingCss = `
@layer workdsh-business {

.connector-listing-dialog *{box-sizing:border-box}
.connector-listing-dialog:focus-visible{outline:none}
.connector-listing-dialog .wd-dialog-close{top:16px;right:16px;width:32px;height:32px;min-height:0;padding:0;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-tertiary)}
.connector-listing-dialog .wd-dialog-close span{font-size:25px;line-height:1}
.connector-listing-dialog .wd-dialog-close:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.connector-listing-dialog .listing-header{flex:none;padding:24px 64px 16px 24px}
.connector-listing-dialog .listing-header h2{margin:0 0 4px;font-size:20px;line-height:28px;font-weight:600}
.connector-listing-dialog .listing-header p{margin:0;font-size:13px;color:var(--dsw-alias-label-tertiary)}
.connector-listing-dialog .listing-content{flex:1 1 auto;min-height:0;overflow:auto;display:grid;gap:16px;padding:0 24px 24px;scrollbar-width:thin;scrollbar-color:var(--dsw-alias-border-l2) transparent}
.connector-listing-dialog .listing-section{padding:16px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-2)}
.connector-listing-dialog .listing-section h3{display:flex;align-items:center;gap:8px;margin:0 0 16px;font-size:14px;font-weight:600}
.connector-listing-dialog .listing-section h3 i{width:3px;height:14px;border-radius:2px;background:var(--dsw-alias-brand-primary)}
.connector-listing-dialog .listing-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}
.connector-listing-dialog .listing-field{display:flex;flex-direction:column;gap:6px;min-width:0}
.connector-listing-dialog .listing-field>span{font-size:13px;color:var(--dsw-alias-label-secondary)}
.connector-listing-dialog .listing-field em{font-style:normal;color:var(--dsw-alias-state-error-primary)}
.connector-listing-dialog .listing-field small{font-size:11px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.connector-listing-dialog .listing-field-wide{grid-column:1/-1}
.connector-listing-dialog .listing-textarea{min-height:84px;resize:vertical}
.connector-listing-dialog .listing-counter{align-self:flex-end}
.connector-listing-dialog .listing-icon-field{display:flex;gap:14px;align-items:flex-start;margin-bottom:16px}
.connector-listing-dialog .listing-icon{display:grid;place-items:center;width:64px;height:64px;flex:none;overflow:hidden;border:1px dashed var(--dsw-alias-border-l2);border-radius:50%;background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-brand-text);font-size:22px;font-weight:700}
.connector-listing-dialog .listing-icon img{width:100%;height:100%;object-fit:cover}
.connector-listing-dialog .listing-icon-actions{display:flex;flex-direction:column;gap:6px;min-width:0}
.connector-listing-dialog .listing-icon-buttons{display:flex;gap:8px}
.connector-listing-dialog .listing-icon-actions small{font-size:11px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
/* 业务场景多选：绝对定位浮层，打开时不顶开下方字段。 */
.connector-listing-dialog .scene-select{position:relative;z-index:1}
.connector-listing-dialog .scene-select:has(.scene-panel){z-index:40}
.connector-listing-dialog .scene-trigger{display:flex;align-items:center;gap:8px;width:100%;min-height:36px;padding:6px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:6px;background:var(--dsw-alias-bg-layer-1);text-align:left}
.connector-listing-dialog .scene-trigger span:first-child{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.connector-listing-dialog .scene-trigger .placeholder{color:var(--dsw-alias-label-tertiary)}
.connector-listing-dialog .scene-trigger svg{flex:none;color:var(--dsw-alias-label-tertiary);transition:transform .12s ease}
.connector-listing-dialog .scene-trigger.open svg{transform:rotate(180deg)}
.connector-listing-dialog .scene-panel{position:absolute;left:0;right:0;top:calc(100% + 4px);z-index:1;max-height:min(280px,40vh);overflow:auto;padding:8px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1);box-shadow:0 10px 28px color-mix(in srgb,var(--dsw-alias-label-primary) 14%,transparent)}
.connector-listing-dialog .scene-row{display:flex;align-items:center;gap:6px;min-height:32px}
.connector-listing-dialog .scene-expand{display:grid;place-items:center;width:20px;height:20px;min-height:0;padding:0;border:0;background:transparent;color:var(--dsw-alias-label-tertiary)}
.connector-listing-dialog .scene-expand.placeholder{visibility:hidden}
.connector-listing-dialog .scene-expand svg{transition:transform .12s ease}
.connector-listing-dialog .scene-expand.open svg{transform:rotate(90deg)}
.connector-listing-dialog .scene-label{display:flex;align-items:center;gap:8px;cursor:pointer;font-size:13px}
.connector-listing-dialog .scene-label input{width:15px;height:15px;min-height:0;padding:0;margin:0}
.connector-listing-dialog .scene-option{display:flex;align-items:center;width:100%;min-height:32px;padding:0 8px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-primary);font-size:13px;text-align:left;cursor:pointer}
.connector-listing-dialog .scene-option:hover{background:var(--dsw-alias-interactive-bg-hover)}
.connector-listing-dialog .scene-option.selected{background:color-mix(in srgb,var(--dsw-alias-brand-primary) 12%,transparent);color:var(--dsw-alias-brand-text);font-weight:600}
.connector-listing-dialog .scene-group{margin:6px 0 2px;padding:0 8px;font-size:11px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.connector-listing-dialog .scene-group:first-child{margin-top:0}
.connector-listing-dialog .visually-hidden{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
/* 提交错误固定在内容区与按钮之间，不随表单滚动消失。 */
.connector-listing-dialog .listing-error-banner{flex:none;display:flex;align-items:flex-start;gap:10px;margin:0 24px 12px;padding:10px 14px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-error-primary) 42%,transparent);border-radius:10px;background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 12%,var(--dsw-alias-bg-layer-1));color:var(--dsw-alias-state-error-primary);font-size:13px;line-height:20px;font-weight:500}
.connector-listing-dialog .listing-error-banner::before{content:"!";flex:none;display:grid;place-items:center;width:18px;height:18px;margin-top:1px;border-radius:50%;background:var(--dsw-alias-state-error-primary);color:#fff;font-size:12px;font-weight:700;line-height:1}
.connector-listing-dialog .listing-error-banner button{margin-left:auto}
.connector-listing-dialog .listing-footer{flex:none;display:flex;justify-content:flex-end;gap:8px;padding:16px 24px;border-top:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1)}
.connector-listing-dialog .listing-submit{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-inverted);border-color:var(--dsw-alias-border-l2);font-weight:600}
.connector-listing-dialog button:disabled{opacity:.5;cursor:default}
.connector-listing-dialog .error{margin:0;color:var(--dsw-alias-state-error-primary);font-size:13px}
.connector-listing-dialog .error button{margin-left:10px}
.connector-listing-dialog .muted{color:var(--dsw-alias-label-tertiary);font-size:13px}
.wd-connectors .status-badge{display:inline-flex;align-items:center;padding:3px 10px;border-radius:999px;font-size:12px;font-weight:500;white-space:nowrap}
.wd-connectors .status-badge.pending{background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 18%,transparent);color:var(--dsw-alias-state-warn-primary)}
.wd-connectors .status-badge.success{background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 16%,transparent);color:var(--dsw-alias-state-success-primary)}
.wd-connectors .status-badge.error{background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 14%,transparent);color:var(--dsw-alias-state-error-primary)}
.wd-connectors .status-badge.neutral{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}
/* 申请卡：纵向铺满，底部状态栏与操作区左右固定对齐，与技能「我的申请」一致。 */
.wd-connectors .application-card{display:flex;flex-direction:column;min-height:168px}
.wd-connectors .application-card .application-desc{flex:1;margin:8px 0 0;min-height:44px;max-height:44px;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;line-height:22px}
.wd-connectors .application-card .application-foot{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:auto;padding-top:12px;min-height:40px}
.wd-connectors .application-card .application-meta{display:flex;align-items:center;gap:10px;min-width:0;flex:1;margin:0;flex-wrap:nowrap}
.wd-connectors .application-card .application-meta .status-badge{flex:none;min-width:3.5em;justify-content:center}
.wd-connectors .application-card .application-version{flex:none;min-width:5.5em;color:var(--dsw-alias-label-tertiary);font-size:11px;white-space:nowrap}
.wd-connectors .application-card .application-time{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-tertiary);font-size:11px}
.wd-connectors .application-card .application-actions{display:flex;align-items:center;justify-content:flex-end;gap:8px;flex:none;margin:0;min-height:32px;min-width:72px}
.wd-connectors .application-card .application-actions-spacer{display:inline-block;width:72px;height:32px}
.wd-connectors .application-card .withdraw,.wd-connectors .application-card .relist,.wd-connectors .application-card .install{flex:none;min-height:32px;height:32px;padding:0 12px;font-size:12px}
.wd-connectors .notice{color:var(--dsw-alias-state-success-primary)}
@media(max-width:640px){.wd-dialog.connector-listing-dialog{width:calc(100vw - 24px);max-height:calc(100dvh - 24px)}.connector-listing-dialog .listing-header{padding:20px 60px 14px 20px}.connector-listing-dialog .listing-content{padding:0 20px 20px}.connector-listing-dialog .listing-footer{padding:14px 20px}.connector-listing-dialog .listing-grid{grid-template-columns:1fr}}

}
${controlsCss}
.wd-dialog.connector-listing-dialog{width:min(760px,calc(100vw - 40px));height:auto;max-height:calc(100dvh - 48px);padding:0;border-radius:16px;display:flex;flex-direction:column;overflow:hidden;background:var(--dsw-alias-bg-layer-1);font:14px/22px "PingFang SC","Microsoft YaHei",sans-serif}
.connector-listing-dialog :is(select,textarea){width:100%;min-height:36px;padding:6px 10px;border:1px solid var(--dsw-alias-border-l4);border-radius:12px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;box-shadow:none}
.connector-listing-dialog :is(select,textarea):focus-visible{border-color:var(--dsw-alias-state-business-primary);outline:none}
.connector-listing-dialog .wd-form-input{display:flex;align-items:center;width:100%;height:36px;min-height:36px;padding:0 10px;border:1px solid var(--dsw-alias-border-l4);border-radius:12px;background:var(--dsw-alias-bg-layer-1);box-shadow:none}
.connector-listing-dialog .wd-form-input:focus-within{border-color:var(--dsw-alias-state-business-primary)}
.connector-listing-dialog .wd-form-input input{flex:1;width:auto;min-width:0;height:100%;min-height:0;padding:0;border:0;border-radius:0;background:transparent;box-shadow:none;outline:none;font:inherit;color:var(--dsw-alias-label-primary)}
.connector-listing-dialog .listing-tags{display:flex;align-items:center;flex-wrap:wrap;gap:6px;width:100%;min-height:36px;padding:4px 8px;border:1px solid var(--dsw-alias-border-l4);border-radius:12px;background:var(--dsw-alias-bg-layer-1);cursor:text}
.connector-listing-dialog .listing-tags:focus-within{border-color:var(--dsw-alias-state-business-primary)}
.connector-listing-dialog .listing-tags .wd-form-input{flex:1 1 160px;width:auto;min-width:160px;height:26px;min-height:26px;padding:0 4px;border:0;border-radius:0;background:transparent}
.connector-listing-dialog .listing-tag{display:inline-flex;align-items:center;gap:4px;padding:1px 6px;border:1px solid var(--dsw-alias-border-l2);border-radius:4px;background:var(--dsw-alias-bg-layer-2);font-size:12px;line-height:20px}
.connector-listing-dialog .listing-tag button{width:16px;height:16px;min-height:0;padding:0;border:0;border-radius:50%;background:transparent;color:var(--dsw-alias-label-tertiary);font-size:13px;line-height:1}
.connector-listing-dialog .listing-radio-group{display:flex;align-items:center;gap:20px;min-height:36px}
.connector-listing-dialog .listing-radio{display:inline-flex;align-items:center;gap:6px;font-size:13px;cursor:pointer}
.connector-listing-dialog .listing-radio input{width:15px;height:15px;min-width:0;min-height:0;margin:0;padding:0;border:0;background:transparent}
.connector-listing-dialog .header-kv-list{display:flex;flex-direction:column;gap:8px;margin-top:4px}
.connector-listing-dialog .header-kv-row{display:flex;align-items:center;gap:8px}
.connector-listing-dialog .header-kv-row .wd-form-input{flex:1;min-width:0}
.connector-listing-dialog .header-kv-row .header-remove{flex:none;min-height:32px;height:32px;padding:0 10px;font-size:12px}
.connector-listing-dialog .header-add{align-self:stretch;min-height:36px;border-style:dashed}
`;
