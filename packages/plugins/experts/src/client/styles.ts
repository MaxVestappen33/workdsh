import { controlsCss, modalCss, tongyunConfirmModalCss } from 'workdsh-ui';
const dialogCss = `${modalCss}\n${tongyunConfirmModalCss}`;

export const expertsCss = `${dialogCss}
@layer workdsh-business {

.wd-experts{overflow:auto;box-sizing:border-box}
.wd-experts{height:100%;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:14px/22px "PingFang SC","Microsoft YaHei",sans-serif;padding:24px}
.wd-experts *{box-sizing:border-box}
.wd-experts .nav-toggle{display:none}
.wd-experts button,.wd-experts input,.wd-experts select,.wd-experts textarea{font:inherit;color:inherit}
.wd-experts button{cursor:pointer}
.wd-experts button{border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-2);min-height:36px;padding:6px 12px}
.wd-experts button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.wd-experts button:disabled{cursor:not-allowed}
.wd-experts button:disabled{color:var(--dsw-alias-label-dimmed)}
.wd-experts input,.wd-experts select,.wd-experts textarea{border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);min-height:36px;padding:6px 12px}
.wd-experts :focus-visible{outline-offset:3px}
.wd-experts :focus-visible{outline:2px solid var(--dsw-alias-brand-primary)}
.wd-experts .muted{color:var(--dsw-alias-label-tertiary)}
.wd-experts .cap-header{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:24px}
.wd-experts .cap-tab{display:flex;align-items:center;gap:7px;white-space:nowrap}
.wd-experts .cap-tab{border:0;background:transparent;min-height:38px;padding:6px 14px;border-radius:8px}
.wd-experts .cap-tab.active{background:var(--dsw-alias-interactive-bg-hover)}
.wd-experts .cap-tab:disabled{cursor:default}
.wd-experts .cap-tab:disabled{color:var(--dsw-alias-label-tertiary)}
.wd-experts .search{margin-left:auto;width:250px;min-width:150px}
.wd-experts .mine-toggle,.wd-experts .create-expert{white-space:nowrap}
.wd-experts .mine-toggle.active{background:var(--dsw-alias-interactive-bg-hover);border-color:var(--dsw-alias-border-l2)}
.wd-experts .create-expert{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-inverted);border-color:var(--dsw-alias-border-l2);font-weight:600}
.wd-experts .section-head{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:16px;border-bottom:1px solid var(--dsw-alias-border-l2)}
.wd-experts .section-head{padding-bottom:16px}
.wd-experts .section-head h1{margin:0}
.wd-experts .section-head h1{font-size:25px;line-height:34px;font-weight:600}
.wd-experts .back-center{margin:0 0 20px}
.wd-experts .back-center{border:0;background:transparent;color:var(--dsw-alias-label-tertiary);padding-left:0}
.wd-experts .work-types{display:flex;gap:24px}
.wd-experts .work-types button{background:transparent;border:0;padding:0;color:var(--dsw-alias-label-tertiary);font-size:22px;font-weight:600}
.wd-experts .work-types button.active{color:var(--dsw-alias-label-primary)}
.wd-experts .work-types span{margin-left:10px}
.wd-experts .work-types span{font-size:12px;color:var(--dsw-alias-label-tertiary);font-weight:400}
.wd-experts .domain-tags{display:flex;gap:6px;flex-wrap:wrap}
.wd-experts .domain-tags span{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-tertiary);font-size:11px;border-radius:4px;padding:3px 7px}
/* 应用场景筛选：与技能市场同款胶囊（全部 = 不筛选）。 */
.wd-experts .scene-bar{display:flex;flex-wrap:wrap;gap:4px;margin:0 0 16px}
.wd-experts .scene-bar button{padding:6px 12px;border:0;border-radius:9px;background:transparent;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.wd-experts .scene-bar button:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.wd-experts .scene-bar button.active{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);font-weight:600}
/* 我的申请：审批状态筛选与技能 listing-toolbar 同口径。 */
.wd-experts .listing-toolbar{display:flex;align-items:center;gap:12px;margin:0 0 18px;min-height:36px}
.wd-experts .listing-status-filter{display:flex;align-items:center;gap:12px;font-size:13px;color:var(--dsw-alias-label-secondary)}
.wd-experts .listing-status-filter .scene-select{position:relative;z-index:1;min-width:160px}
.wd-experts .listing-status-filter .scene-select:has(.scene-panel){z-index:40}
.wd-experts .listing-status-filter .scene-trigger{display:flex;align-items:center;gap:8px;width:100%;min-height:32px;padding:4px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:6px;background:var(--dsw-alias-bg-layer-1);text-align:left;font:inherit;color:var(--dsw-alias-label-primary)}
.wd-experts .listing-status-filter .scene-trigger span:first-child{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wd-experts .listing-status-filter .scene-trigger svg{flex:none;color:var(--dsw-alias-label-tertiary);transition:transform .12s ease}
.wd-experts .listing-status-filter .scene-trigger.open svg{transform:rotate(180deg)}
.wd-experts .listing-status-filter .scene-panel{position:absolute;left:0;right:0;top:calc(100% + 4px);z-index:1;max-height:min(280px,40vh);overflow:auto;padding:8px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1);box-shadow:0 10px 28px color-mix(in srgb,var(--dsw-alias-label-primary) 14%,transparent)}
.wd-experts .listing-status-filter .scene-option{display:flex;align-items:center;width:100%;min-height:32px;padding:0 8px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-primary);font-size:13px;text-align:left;cursor:pointer}
.wd-experts .listing-status-filter .scene-option:hover{background:var(--dsw-alias-interactive-bg-hover)}
.wd-experts .listing-status-filter .scene-option.selected{background:color-mix(in srgb,var(--dsw-alias-brand-primary) 12%,transparent);color:var(--dsw-alias-brand-text);font-weight:600}
.wd-experts .local-card .auth-reason{display:block;overflow:hidden;margin:4px 0 0;color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px;text-overflow:ellipsis;white-space:nowrap}
.wd-experts .counts{margin:0 0 16px}
.wd-experts .counts{font-size:12px;color:var(--dsw-alias-label-tertiary)}
.wd-experts .counts.error{color:var(--dsw-alias-state-error-primary)}
/* 成功提示沿用技能市场口径：与计数同一行、只换颜色，不再额外占一块可关闭提示卡。 */
.wd-experts .counts.notice{display:block;margin:0 0 16px;padding:0;border:0;background:transparent;font-size:12px;color:var(--dsw-alias-state-success-primary)}
/* 市场条目安装失败：卡片底部就地展示（对齐技能市场 card-error），最多两行截断。 */
.wd-experts .card-error{overflow:hidden;margin:8px 0 0;color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
/* Loading line only: centered like the skill market footer, so no placeholder cards. */
.wd-experts .remote-status{display:flex;justify-content:center;padding:22px 0 6px;color:var(--dsw-alias-label-tertiary);font-size:12px}
/* 列表/卡片区：覆盖层只罩这一块，顶部页签、搜索与筛选保持可点。 */
.wd-experts .expert-content{position:relative;min-height:120px}
.wd-experts .grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:22px}
.wd-experts .card{position:relative;min-width:0;display:flex;flex-direction:column;gap:12px}
.wd-experts .card{border-radius:18px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);min-height:150px;padding:14px}
/* 骨架卡与真实卡片同规格（14px 内边距、18px 圆角），加载态与列表不错位。 */
.wd-experts .wd-card-skeleton.v-avatar{min-height:150px;padding:14px;border-radius:18px}
.wd-experts .card:hover{border-color:var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2)}
.wd-experts .card.draft{border-style:dashed}
.wd-experts .card.unavailable{opacity:.62}
.wd-experts .card-top{display:flex;align-items:flex-start;gap:14px;min-width:0}
.wd-experts .card-open{display:flex;align-items:flex-start;gap:14px;min-width:0;flex:1;text-align:left}
.wd-experts .card-open{padding:0;border:0;background:transparent}
.wd-experts .card-open:hover:not(:disabled){background:transparent}
.wd-experts .avatar{display:inline-grid;place-items:center;width:46px;flex:none;overflow:hidden}
.wd-experts .avatar{height:46px;border-radius:50%;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);font-weight:700;font-size:18px}
.wd-experts .avatar img{width:100%;object-fit:cover}
.wd-experts .avatar img{height:100%}
.wd-experts .card-title{min-width:0;flex:1}
.wd-experts .card-title strong{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wd-experts .card-title strong{font-weight:600;font-size:17px}
.wd-experts .card-meta{display:block;margin-top:3px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wd-experts .card-meta{font-size:12px;color:var(--dsw-alias-label-tertiary)}
/* 第二行状态标签：来源节点 + 公开状态，单行排列，窄宽度裁切而不撑破卡片。 */
.wd-experts .card-meta-tags{display:flex;flex-wrap:nowrap;align-items:center;gap:6px;min-width:0;margin-top:4px;overflow:hidden}
.wd-experts .card-meta-tags .wd-tag-single{flex:0 1 auto;min-width:0;overflow:hidden}
.wd-experts .card p.desc{margin:0;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.wd-experts .card p.desc{font-size:12px;line-height:20px;color:var(--dsw-alias-label-secondary)}
.wd-experts .card-foot{display:flex;align-items:center;gap:8px;margin-top:auto;flex-wrap:wrap}
.wd-experts .badge{white-space:nowrap}
.wd-experts .badge{font-size:11px;padding:2px 8px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary)}
.wd-experts .badge.ready{color:var(--dsw-alias-state-success-primary);border-color:var(--dsw-alias-state-success-primary)}
.wd-experts .badge.warn{color:var(--dsw-alias-state-warn-primary);border-color:var(--dsw-alias-state-warn-primary)}
.wd-experts .card p.auth-reason{margin:6px 0 0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.wd-experts .badge.bad{color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-warn-primary)}
.wd-experts .more-button{width:34px}
.wd-experts .more-button{min-height:30px;padding:0;border:0;font-size:18px;background:transparent;color:var(--dsw-alias-label-secondary)}
.wd-experts .card-actions{position:relative}
.wd-experts .card-menu{position:absolute;z-index:20;right:0;top:calc(100% + 6px);width:172px}
.wd-experts .card-menu{padding:8px;background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l2);border-radius:14px;box-shadow:0 14px 36px var(--dsw-alias-bg-mask-2)}
.wd-experts .card-menu button{display:block;width:100%;text-align:left}
.wd-experts .card-menu button{border:0;background:transparent;min-height:40px;padding:8px 12px;border-radius:8px}
.wd-experts .card-menu button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.wd-experts .card-menu .danger{color:var(--dsw-alias-state-error-primary)}
.wd-experts .card.menu-open{z-index:25}
.wd-experts .empty{text-align:center}
.wd-experts .empty{padding:64px 20px}
.wd-experts .empty strong{display:block;margin-bottom:8px}
.wd-experts .empty strong{font-size:16px}
.wd-experts .empty .empty-text{display:block;font-size:14px;font-weight:400;color:var(--dsw-alias-label-tertiary)}
.wd-experts .empty .empty-actions{display:flex;gap:10px;justify-content:center;margin-top:18px}
.wd-experts .skeleton{background-size:200% 100%;animation:wd-shimmer 1.3s infinite}
.wd-experts .skeleton{border-radius:17px;border:1px solid var(--dsw-alias-border-l2);background:linear-gradient(100deg,var(--dsw-alias-bg-layer-1) 30%,var(--dsw-alias-bg-layer-2) 50%,var(--dsw-alias-bg-layer-1) 70%);min-height:150px}
@keyframes wd-shimmer{to{background-position:-200% 0}}
.wd-experts .notice{display:flex;gap:10px;align-items:flex-start;margin:0 0 16px}
.wd-experts .notice{padding:12px 14px;border-radius:12px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1)}
.wd-experts .notice.error{border-color:var(--dsw-alias-state-warn-primary);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 10%,var(--dsw-alias-bg-layer-1))}
.wd-experts .notice.warn{border-color:var(--dsw-alias-state-warn-primary);background:var(--dsw-alias-state-warn-tertiary)}
.wd-experts .notice.info{border-color:var(--dsw-alias-state-success-primary);background:var(--dsw-alias-state-success-tertiary)}
.wd-experts .notice .notice-body{flex:1;min-width:0}
.wd-experts .notice .notice-body strong{display:block;margin-bottom:2px}
.wd-experts .notice button{min-height:30px;padding:2px 10px}
.expert-dialog{width:min(800px,calc(100vw - 56px));display:flex;flex-direction:column;overflow:hidden}
.expert-dialog{max-height:min(820px,calc(100dvh - 80px));padding:0}
.wd-dialog.expert-dialog,.wd-dialog.editor-dialog{box-sizing:border-box}
.wd-dialog.editor-dialog>.wd-dialog-close{top:16px;right:16px}
.expert-dialog :focus-visible{outline-offset:3px}
.expert-dialog :focus-visible{outline:2px solid var(--dsw-alias-brand-text)}
.expert-dialog .notice.info{border:0;padding:0;background:transparent;font-size:12px;color:var(--dsw-alias-label-tertiary)}
.expert-dialog .notice.info strong{display:none}
.expert-dialog .dialog-scroll{overflow:auto}
.expert-dialog .dialog-scroll{padding:24px}
.expert-dialog .detail-header{display:grid;grid-template-columns:48px minmax(0,1fr);gap:16px;align-items:start}
.expert-dialog .detail-header{padding-right:52px}
.wd-dialog.expert-dialog .detail-avatar{width:48px;display:grid;place-items:center;overflow:hidden}
.wd-dialog.expert-dialog .detail-avatar{height:48px;border-radius:50%;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);font-size:22px;font-weight:600}
.expert-dialog .detail-avatar img{width:100%;object-fit:cover}
.expert-dialog .detail-avatar img{height:100%}
.expert-dialog .detail-title h1{margin:0;overflow-wrap:anywhere}
.expert-dialog .detail-title h1{font-size:20px;line-height:28px}
.expert-dialog .detail-subtitle{margin:6px 0 0}
.expert-dialog .detail-subtitle{color:var(--dsw-alias-label-tertiary);font-size:13px}
.expert-dialog .detail-title>.detail-head-actions{margin-top:14px;justify-content:flex-start}
.expert-dialog .detail-head-actions{display:flex;gap:8px;align-items:center;flex-wrap:wrap;justify-content:flex-end}
.expert-dialog .summon{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-inverted);border-color:var(--dsw-alias-border-l2);font-weight:600}
.expert-dialog button{cursor:pointer}
.expert-dialog button{font:inherit;min-height:38px;padding:7px 15px;border:1px solid var(--dsw-alias-border-l2);border-radius:9px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.expert-dialog button:disabled{cursor:not-allowed}
.expert-dialog button:disabled{opacity:.5}
.expert-dialog .detail-section-title{display:flex;align-items:center;gap:9px;margin:30px 0 12px}
.expert-dialog .detail-section-title{font-size:17px;font-weight:600}
.expert-dialog .detail-desc{white-space:pre-wrap;overflow-wrap:anywhere;margin:0}
.expert-dialog .detail-desc{color:var(--dsw-alias-label-primary);line-height:1.7}
.expert-dialog .tag-row{display:flex;flex-wrap:wrap;gap:8px;margin:16px 0 0}
.expert-dialog .tag{font-size:12px;padding:3px 10px;border-radius:999px;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary)}
.expert-dialog .example-list{display:grid;gap:10px}
.expert-dialog .example{display:flex;align-items:center;gap:12px;width:100%;text-align:left}
.expert-dialog .example{padding:14px 16px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-1)}
.expert-dialog .example:disabled{color:var(--dsw-alias-label-secondary);opacity:.7}
.expert-dialog .example:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-border-l2)}
.expert-dialog .example .example-text{flex:1;min-width:0}
.expert-dialog .example .example-text strong{display:block;margin-bottom:2px}
.expert-dialog .example .example-text span{white-space:pre-wrap;overflow-wrap:anywhere}
.expert-dialog .example .example-text span{color:var(--dsw-alias-label-tertiary);font-size:14px;line-height:1.65}
.expert-dialog .cap-list{display:grid;gap:8px}
.expert-dialog .cap-row{display:flex;align-items:center;gap:10px}
.expert-dialog .cap-row{padding:10px 14px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1)}
.expert-dialog .cap-row .cap-state{margin-left:auto;white-space:nowrap}
.expert-dialog .cap-row .cap-state{font-size:12px}
.expert-dialog .cap-row.ok .cap-state{color:var(--dsw-alias-state-success-primary)}
.expert-dialog .cap-row.missing{border-color:var(--dsw-alias-state-warn-primary);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 10%,var(--dsw-alias-bg-layer-1))}
.expert-dialog .cap-row.missing .cap-state{color:var(--dsw-alias-state-error-primary)}
 .expert-dialog .team-member-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:20px 16px;margin:16px 0 24px}
.expert-dialog .team-person{min-width:0}
.expert-dialog .team-person summary{display:flex;align-items:center;gap:10px;cursor:pointer;list-style:none}
.expert-dialog .team-person summary::-webkit-details-marker{display:none}
.expert-dialog .member-avatar{width:38px;flex-shrink:0;display:grid;place-items:center;overflow:hidden}
.expert-dialog .member-avatar{height:38px;border-radius:50%;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.expert-dialog .member-avatar img{width:100%;object-fit:cover}
.expert-dialog .member-avatar img{height:100%}
.expert-dialog .member-identity{display:grid;gap:4px;min-width:0}
.expert-dialog .member-identity{font-size:12px;color:var(--dsw-alias-label-tertiary)}
.expert-dialog .member-identity strong{overflow-wrap:anywhere}
.expert-dialog .member-identity strong{font-size:14px;font-weight:500;color:var(--dsw-alias-label-primary)}
.expert-dialog .member-lead{margin-left:6px;white-space:nowrap}
.expert-dialog .member-lead{font-size:11px;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-interactive-bg-hover);border-radius:4px;padding:2px 5px}
.expert-dialog .team-person p{overflow-wrap:anywhere}
.expert-dialog .team-person p{font-size:12px;line-height:1.7}
.expert-dialog .member-responsibility{white-space:pre-wrap;overflow:auto}
.expert-dialog .member-responsibility{max-height:300px}
.expert-dialog .team-workflows article{border-bottom:1px solid var(--dsw-alias-border-l2)}
.expert-dialog .team-workflows article{padding:12px 0}
@media(max-width:900px){.expert-dialog .team-member-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:560px){.expert-dialog .team-member-grid{grid-template-columns:1fr}}
.expert-dialog .expert-settings summary{cursor:pointer;list-style-position:inside;margin:24px 0 12px}
.expert-dialog .expert-settings summary{font-size:16px;font-weight:600}
.expert-work-summary{display:grid;gap:12px;margin:20px 0}
.expert-work-summary>section{border-left:3px solid var(--dsw-alias-brand-text);min-width:0}
.expert-work-summary>section{padding:2px 0 2px 14px}
.expert-dialog .expert-work-summary h3{margin:0 0 6px}
.expert-dialog .expert-work-summary h3{font-size:15px;color:var(--dsw-alias-label-primary)}
.expert-work-summary p{white-space:pre-wrap;overflow-wrap:anywhere;margin:0}
.expert-work-summary p{line-height:1.7;color:var(--dsw-alias-label-secondary)}
.expert-dialog .prose-block{white-space:pre-wrap;overflow-wrap:anywhere;margin:0 0 12px}
.expert-dialog .prose-block{background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);border-radius:12px;padding:16px 18px;color:var(--dsw-alias-label-primary);line-height:1.7}
.expert-dialog .prose-block h4{margin:0 0 6px}
.expert-dialog .prose-block h4{font-size:13px;color:var(--dsw-alias-label-tertiary);font-weight:600}

.wd-confirm-dialog .digest{word-break:break-all}
.wd-confirm-dialog .digest{font:12px/18px ui-monospace,SFMono-Regular,Menlo,monospace;color:var(--dsw-alias-label-tertiary)}
.wd-confirm-dialog .diff-list{margin:0}
.wd-confirm-dialog .diff-list{padding-left:20px;color:var(--dsw-alias-label-secondary);line-height:1.9}
.publish-dialog .publish-scroll{overflow:auto;overflow-wrap:anywhere}
.publish-dialog .publish-scroll{min-height:0;padding-right:4px}
.publish-dialog .usage-preview{font-size:14px;line-height:1.7}
.publish-dialog .usage-preview header{display:flex;align-items:flex-start;gap:16px}
.publish-dialog .usage-preview header>div{min-width:0}
.publish-dialog .preview-avatar{flex-shrink:0;display:grid;place-items:center;width:56px}
.publish-dialog .preview-avatar{height:56px;border-radius:50%;background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-brand-text);font-size:24px;overflow:hidden}
/* 图片头像按容器裁切，避免按原始尺寸溢出、压住标题与正文。 */
.publish-dialog .preview-avatar img{display:block;width:100%;height:100%;object-fit:cover}
.publish-dialog .usage-preview h3{margin:20px 0 8px}
.publish-dialog .usage-preview h3{font-size:15px;color:var(--dsw-alias-label-primary)}
.publish-dialog .usage-preview header h3{margin:0 0 8px}
.publish-dialog .usage-preview header h3{font-size:20px}
.publish-dialog .usage-preview p{white-space:pre-wrap;overflow-wrap:anywhere}
.publish-dialog .preview-tags{display:flex;flex-wrap:wrap;gap:8px}
.publish-dialog .preview-tags span{border:1px solid var(--dsw-alias-border-l2);border-radius:16px;padding:3px 10px;color:var(--dsw-alias-label-tertiary);font-size:12px}
.publish-dialog .preview-example{margin:10px 0}
.publish-dialog .preview-example{border:1px solid var(--dsw-alias-border-l2);border-radius:12px;padding:12px 14px;background:var(--dsw-alias-bg-layer-2)}
.publish-dialog .preview-example p{margin:4px 0 0}
.publish-dialog .usage-preview ul{margin:8px 0}
.publish-dialog .usage-preview ul{padding-left:20px;color:var(--dsw-alias-label-secondary)}
.publish-dialog .usage-preview li{margin:8px 0}
.publish-dialog .usage-preview small{display:block;overflow-wrap:anywhere}
.publish-dialog .usage-preview small{color:var(--dsw-alias-label-tertiary);font-size:12px}
.publish-dialog .preview-settings,.publish-dialog .preview-digests{margin:20px 0 12px;border-top:1px solid var(--dsw-alias-border-l2)}
.publish-dialog .preview-settings,.publish-dialog .preview-digests{padding-top:12px}
.publish-dialog summary{cursor:pointer}
.publish-dialog summary{color:var(--dsw-alias-label-primary)}


.editor-dialog{width:min(760px,calc(100vw - 56px));display:flex;flex-direction:column;overflow:hidden}

.editor-dialog{max-height:min(820px,calc(100dvh - 80px));padding:0}
.editor-dialog .editor-head{display:flex;align-items:center;gap:14px;flex-shrink:0;border-bottom:1px solid var(--dsw-alias-border-l2)}
.editor-dialog .editor-head{padding:24px 84px 24px 28px}
.editor-dialog .editor-head h2{margin:0;flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.editor-dialog .editor-head h2{font-size:20px}
.editor-dialog .editor-scroll{overflow:auto}
.editor-dialog .editor-scroll{min-height:0;padding:22px 28px 28px}
.editor-dialog .editor-foot{display:flex;align-items:center;gap:12px;flex-shrink:0;border-top:1px solid var(--dsw-alias-border-l2)}
.editor-dialog .editor-foot{padding:16px 28px;background:var(--dsw-alias-bg-layer-1)}
.editor-dialog .editor-foot .saved-at{margin-right:auto}
.editor-dialog .editor-foot .saved-at{color:var(--dsw-alias-label-tertiary);font-size:12px}
.editor-dialog .group{margin-bottom:18px}
.editor-dialog .group{border:1px solid var(--dsw-alias-border-l2);border-radius:14px;padding:20px 22px;background:var(--dsw-alias-bg-layer-1)}
.editor-dialog .group>h3{margin:0 0 16px;display:flex;align-items:center;gap:8px}
.editor-dialog .group>h3{font-size:15px}
.editor-dialog .field{margin-bottom:16px}
.editor-dialog .field:last-child{margin-bottom:0}
.editor-dialog .field label{display:block;margin-bottom:6px}
.editor-dialog .field label{font-weight:600;font-size:13px}
.editor-dialog .field .hint{margin-top:4px}
.editor-dialog .field .hint{color:var(--dsw-alias-label-dimmed);font-size:12px}
.editor-dialog .field .field-error{margin-top:4px}
.editor-dialog .field .field-error{color:var(--dsw-alias-state-error-primary);font-size:12px}
.editor-dialog :is(input,.wd-form-input),.editor-dialog textarea{box-sizing:border-box;width:100%;min-width:0}
.editor-dialog input,.editor-dialog textarea{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l2);border-radius:9px;padding:10px 12px;font:inherit}
.editor-dialog :is(input,.wd-form-input):focus-visible,.editor-dialog textarea:focus-visible{outline-offset:2px}
.editor-dialog input:focus-visible,.editor-dialog textarea:focus-visible{outline:2px solid var(--dsw-alias-brand-text)}
.editor-dialog .tag-editor{grid-template-columns:repeat(2,minmax(0,1fr))}
.editor-dialog .example-editor-row{display:grid;gap:10px}
.editor-dialog .example-editor-row{padding:16px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-1)}
.editor-dialog .example-editor-row textarea{resize:vertical}
.editor-dialog .example-editor-row textarea{min-height:100px;line-height:1.65}
.editor-dialog .example-editor-row .remove{justify-self:end}
.editor-dialog .example-editor-row .remove{color:var(--dsw-alias-state-error-primary)}

.editor-dialog .field textarea{resize:vertical}

.editor-dialog .field textarea{min-height:88px;line-height:1.7;font:13px/22px "PingFang SC","Microsoft YaHei",sans-serif}
.editor-dialog .field textarea.prose{min-height:120px}
.editor-dialog .field .counter{float:right}
.editor-dialog .field .counter{color:var(--dsw-alias-label-dimmed);font-size:12px;font-weight:400}
.editor-dialog .field.invalid input,.editor-dialog .field.invalid textarea{border-color:var(--dsw-alias-state-error-primary)}
.editor-dialog .list-editor{display:grid;gap:10px}
.editor-dialog .list-row{display:flex;gap:8px;align-items:flex-start}
.editor-dialog .list-row input,.editor-dialog .list-row textarea{flex:1;min-width:0}
.editor-dialog .list-row .remove{flex:none}
.editor-dialog .list-row .remove{min-height:36px;padding:0 12px;color:var(--dsw-alias-state-error-primary)}
.editor-dialog .add-row{justify-self:start}
.editor-dialog .add-row{background:transparent;border:1px dashed var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary)}
.editor-dialog button{cursor:pointer}
.editor-dialog button{font:inherit;min-height:38px;padding:7px 15px;border:1px solid var(--dsw-alias-border-l2);border-radius:9px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary)}
.editor-dialog button:disabled{cursor:not-allowed}
.editor-dialog button:disabled{opacity:.5}
.editor-dialog .primary{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-inverted);border-color:var(--dsw-alias-border-l2);font-weight:600}
.editor-dialog .conflict{margin-bottom:18px}
.editor-dialog .conflict{border:1px solid var(--dsw-alias-state-warn-primary);background:var(--dsw-alias-state-warn-tertiary);border-radius:12px;padding:16px 18px}
.editor-dialog .conflict h4{margin:0 0 8px}
.editor-dialog .conflict h4{color:var(--dsw-alias-state-warn-primary)}
.editor-dialog .conflict .conflict-actions{display:flex;gap:10px;margin-top:12px}
.editor-dialog .issues{margin-bottom:18px}
.editor-dialog .issues{border:1px solid var(--dsw-alias-state-warn-primary);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 10%,var(--dsw-alias-bg-layer-1));border-radius:12px;padding:14px 18px}
.editor-dialog .issues h4{margin:0 0 8px}
.editor-dialog .issues h4{color:var(--dsw-alias-state-error-primary)}
.editor-dialog .issues ul{margin:0}
.editor-dialog .issues ul{padding-left:20px;color:var(--dsw-alias-label-primary);line-height:1.9}
.editor-dialog .equipped-row{display:flex;align-items:center;gap:12px}
.editor-dialog .equipped-row{padding:10px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-2)}
.editor-dialog .equipped-row strong{flex:1;min-width:0;overflow-wrap:anywhere}
.editor-dialog .equipped-row .remove{color:var(--dsw-alias-state-error-primary)}
.editor-dialog .skill-picker{margin-top:16px}
.editor-dialog .skill-picker{padding:16px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-2)}
.editor-dialog .skill-picker h4{margin:0 0 12px}
.editor-dialog .skill-picker-list{overflow:auto;margin-top:12px;display:grid;gap:8px}
.editor-dialog .skill-picker-list{max-height:300px}
.editor-dialog .skill-choice{display:flex;align-items:flex-start;gap:12px;cursor:pointer}
.editor-dialog .skill-choice{padding:12px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px}
.editor-dialog .skill-choice :is(input,.wd-form-input){width:18px;flex:none;margin:3px 0;accent-color:var(--dsw-alias-state-success-primary)}
.editor-dialog .skill-choice input{height:18px;padding:0}
.editor-dialog .skill-choice>span{flex:1;min-width:0;overflow-wrap:anywhere}
.editor-dialog .skill-choice small,.expert-dialog .skill-copy small{display:block;margin-top:4px}
.editor-dialog .skill-choice small,.expert-dialog .skill-copy small{color:var(--dsw-alias-label-tertiary);line-height:1.6}
.editor-dialog .skill-choice>small{flex:none}
.editor-dialog .skill-choice>small{font-size:12px}
.editor-dialog .picker-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:12px}
.expert-dialog .skill-copy{flex:1;min-width:0;overflow-wrap:anywhere}
.import-dialog{width:min(720px,calc(100vw - 40px))}
.import-dialog{padding:24px}
.import-dialog h2{margin:0 56px 20px 0}
.import-dialog h2{font-size:23px}
.import-dialog button,.import-dialog select{font:inherit;color:inherit}
.import-dialog .dropzone{width:100%;display:grid;place-content:center;justify-items:center;gap:10px;cursor:pointer}
.import-dialog .dropzone{min-height:200px;border:1px dashed var(--dsw-alias-border-l2);border-radius:18px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary)}
.import-dialog .dropzone:hover,.import-dialog .dropzone.dragging{border-color:var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2)}
.import-dialog .dropzone:disabled{cursor:wait}
.import-dialog .dropzone:disabled{opacity:.7}
.import-dialog .upload-glyph{width:50px;display:grid;place-items:center}
.import-dialog .upload-glyph{height:42px;border:2px solid var(--dsw-alias-border-l2);border-radius:8px;font-size:24px;color:var(--dsw-alias-label-tertiary)}
.import-dialog .dropzone strong{font-size:17px;font-weight:500}
.import-dialog .dropzone small{color:var(--dsw-alias-label-tertiary)}
.import-dialog .visually-hidden{position:absolute;width:1px;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap}
.import-dialog .visually-hidden{height:1px;padding:0;border:0}
.import-dialog .review{margin-top:24px}
.import-dialog .review h3{margin:0 0 12px}
.import-dialog .review h3{font-size:17px}
.import-dialog dl{display:grid;grid-template-columns:110px 1fr;gap:10px;margin:16px 0}
.import-dialog dt{color:var(--dsw-alias-label-tertiary)}
.import-dialog dd{margin:0;overflow-wrap:anywhere}
.import-dialog .issue-list{margin:8px 0 0}
.import-dialog .issue-list{padding-left:20px;color:var(--dsw-alias-state-error-primary);line-height:1.9}
.import-dialog .import-actions{display:flex;justify-content:flex-end;gap:10px;margin-top:22px}
.import-dialog .import-actions button{cursor:pointer}
.import-dialog .import-actions button{min-height:42px;padding:8px 18px;border:1px solid var(--dsw-alias-border-l2);border-radius:9px;background:var(--dsw-alias-bg-layer-2)}
.import-dialog .import-actions .install{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-inverted);border-color:var(--dsw-alias-border-l2);font-weight:600}
.import-dialog .error{margin:16px 0 0}
.import-dialog .error{color:var(--dsw-alias-state-error-primary)}
.wd-experts svg,.expert-dialog svg,.editor-dialog svg,.publish-dialog svg,.import-dialog svg{width:20px;stroke:currentColor;stroke-width:1.7;fill:none;stroke-linecap:round}
.wd-experts svg,.expert-dialog svg,.editor-dialog svg,.publish-dialog svg,.import-dialog svg{height:20px}
.wd-experts .error-text{color:var(--dsw-alias-state-error-primary)}
@media(max-width:1400px){.wd-experts .grid{grid-template-columns:repeat(3,minmax(0,1fr))}}
@media(max-width:1100px){.wd-experts .grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:900px){.wd-experts .search{order:2;margin-left:0;flex:1}.expert-dialog .detail-header{grid-template-columns:48px minmax(0,1fr)}.wd-dialog.expert-dialog .detail-avatar{width:48px}.wd-dialog.expert-dialog .detail-avatar{height:48px;font-size:22px}.expert-dialog .detail-title>.detail-head-actions{justify-content:flex-start}}
@media(max-width:600px){.wd-experts{padding:16px}.wd-experts .nav-toggle{display:block}.wd-experts .grid{grid-template-columns:1fr}.wd-experts .card-menu{right:auto;left:0}.expert-dialog{width:calc(100vw - 24px)}.expert-dialog{max-height:calc(100dvh - 24px);height:auto;border-radius:12px}.wd-dialog.expert-dialog,.wd-dialog.editor-dialog{box-sizing:border-box}
.wd-dialog.editor-dialog>.wd-dialog-close{top:16px;right:16px}
.expert-dialog :focus-visible{outline-offset:3px}
.expert-dialog :focus-visible{outline:2px solid var(--dsw-alias-brand-text)}
.expert-dialog .notice.info{border:0;padding:0;background:transparent;font-size:12px;color:var(--dsw-alias-label-tertiary)}
.expert-dialog .notice.info strong{display:none}
.expert-dialog .dialog-scroll{padding:24px 18px}.editor-dialog{width:calc(100vw - 24px)}.editor-dialog{max-height:calc(100dvh - 24px);height:auto;border-radius:12px}.editor-dialog .editor-scroll{padding:18px}.editor-dialog .editor-head{padding-left:18px;padding-right:72px}.editor-dialog .editor-foot{gap:8px;flex-wrap:wrap}.editor-dialog .editor-foot{padding:12px 18px}.editor-dialog .editor-foot .saved-at{flex-basis:100%}.editor-dialog .tag-editor{grid-template-columns:1fr}.import-dialog{padding:24px 18px}.import-dialog dl{grid-template-columns:1fr;gap:4px}.import-dialog dd{margin-bottom:8px}}
@media(prefers-reduced-motion:reduce){.wd-experts .skeleton{animation:none}}


}
/* The shared Modal rules are unlayered; sizing must use the same cascade layer. */
.wd-dialog.editor-dialog{width:min(760px,calc(100vw - 56px));max-height:min(820px,calc(100dvh - 80px))}
@media(max-width:640px){.wd-dialog.editor-dialog{width:calc(100vw - 24px);max-height:calc(100dvh - 24px)}}

/* 专家上架申请弹窗：与技能上架申请同版式。 */
.expert-listing-dialog{display:flex;flex-direction:column;padding:0;overflow:hidden}
.expert-listing-dialog .listing-header{padding:24px 28px 12px;border-bottom:1px solid var(--dsw-alias-border-l2)}
.expert-listing-dialog .listing-header h2{margin:0 0 6px;font-size:20px}
.expert-listing-dialog .listing-header p{margin:0;color:var(--dsw-alias-label-tertiary);font-size:13px}
.expert-listing-dialog .listing-content{overflow:auto;padding:20px 28px 8px}
.expert-listing-dialog .listing-section{padding:16px;margin-bottom:16px;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-layer-2)}
.expert-listing-dialog .listing-section h3{display:flex;align-items:center;gap:8px;margin:0 0 16px;font-size:14px;font-weight:600}
.expert-listing-dialog .listing-section h3 i{width:3px;height:14px;border-radius:2px;background:var(--dsw-alias-brand-primary)}
.expert-listing-dialog .listing-icon-field{display:flex;gap:14px;align-items:flex-start;margin-bottom:16px}
.expert-listing-dialog .listing-icon{display:grid;place-items:center;width:64px;height:64px;flex:none;overflow:hidden;border:1px dashed var(--dsw-alias-border-l2);border-radius:50%;background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-brand-text);font-size:22px;font-weight:700}
.expert-listing-dialog .listing-icon img{width:100%;height:100%;object-fit:cover}
.expert-listing-dialog .listing-icon-actions{display:flex;flex-direction:column;gap:6px;min-width:0}
.expert-listing-dialog .listing-icon-buttons{display:flex;gap:8px}
.expert-listing-dialog .listing-icon-actions small,.expert-listing-dialog .listing-icon-field small{color:var(--dsw-alias-label-tertiary);font-size:12px}
.expert-listing-dialog .listing-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px 18px}
.expert-listing-dialog .listing-field{display:flex;flex-direction:column;gap:6px;min-width:0}
.expert-listing-dialog .listing-field>span{font-size:13px;color:var(--dsw-alias-label-secondary)}
.expert-listing-dialog .listing-field>span em{font-style:normal;color:var(--dsw-alias-state-error-primary);margin-right:2px}
.expert-listing-dialog .listing-field small{color:var(--dsw-alias-label-tertiary);font-size:12px}
.expert-listing-dialog .listing-field-wide{grid-column:1 / -1}
/* 业务场景 / 来源节点 / 关联项：与技能上架同口径的绝对定位浮层，不顶开下方字段。 */
.expert-listing-dialog .scene-select{position:relative;z-index:1}
.expert-listing-dialog .scene-select:has(.scene-panel){z-index:40}
.expert-listing-dialog .scene-trigger{display:flex;align-items:center;gap:8px;width:100%;min-height:36px;padding:6px 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:6px;background:var(--dsw-alias-bg-layer-1);text-align:left;font:inherit;color:var(--dsw-alias-label-primary)}
.expert-listing-dialog .scene-trigger span:first-child{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.expert-listing-dialog .scene-trigger .placeholder{color:var(--dsw-alias-label-tertiary)}
.expert-listing-dialog .scene-trigger svg{flex:none;color:var(--dsw-alias-label-tertiary);transition:transform .12s ease}
.expert-listing-dialog .scene-trigger.open svg{transform:rotate(180deg)}
.expert-listing-dialog .scene-panel{position:absolute;left:0;right:0;top:calc(100% + 4px);z-index:1;max-height:min(280px,40vh);overflow:auto;padding:8px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1);box-shadow:0 10px 28px color-mix(in srgb,var(--dsw-alias-label-primary) 14%,transparent)}
.expert-listing-dialog .scene-row{display:flex;align-items:center;gap:6px;min-height:32px}
.expert-listing-dialog .scene-expand{display:grid;place-items:center;width:20px;height:20px;min-height:0;padding:0;border:0;background:transparent;color:var(--dsw-alias-label-tertiary)}
.expert-listing-dialog .scene-expand.placeholder{visibility:hidden}
.expert-listing-dialog .scene-expand svg{transition:transform .12s ease}
.expert-listing-dialog .scene-expand.open svg{transform:rotate(90deg)}
.expert-listing-dialog .scene-label{display:flex;align-items:center;gap:8px;cursor:pointer;font-size:13px}
.expert-listing-dialog .scene-label input{width:15px;height:15px;min-height:0;padding:0;margin:0}
.expert-listing-dialog .scene-label.mcp-option{min-height:32px;padding:0 4px}
.expert-listing-dialog .scene-option{display:flex;align-items:center;width:100%;min-height:32px;padding:0 8px;border:0;border-radius:6px;background:transparent;color:var(--dsw-alias-label-primary);font-size:13px;text-align:left;cursor:pointer}
.expert-listing-dialog .scene-option:hover{background:var(--dsw-alias-interactive-bg-hover)}
.expert-listing-dialog .scene-option.selected{background:color-mix(in srgb,var(--dsw-alias-brand-primary) 12%,transparent);color:var(--dsw-alias-brand-text);font-weight:600}
.expert-listing-dialog .scene-group{margin:6px 0 2px;padding:0 8px;font-size:11px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.expert-listing-dialog .scene-group:first-child{margin-top:0}
.expert-listing-dialog .listing-textarea{min-height:88px;resize:vertical}
.expert-listing-dialog .listing-counter{align-self:flex-end}
.expert-listing-dialog .listing-tags{display:flex;flex-wrap:wrap;gap:6px;align-items:center;padding:6px;border:1px solid var(--dsw-alias-border-l2);border-radius:9px}
.expert-listing-dialog .listing-tag{display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:999px;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);font-size:12px}
.expert-listing-dialog .listing-tag button{border:0;background:transparent;cursor:pointer;color:var(--dsw-alias-label-tertiary)}
.expert-listing-dialog .listing-radio-group{display:flex;gap:18px}
.expert-listing-dialog .listing-radio{display:flex;align-items:center;gap:6px;font-size:13px}
.expert-listing-dialog .listing-switch{display:flex;align-items:center;gap:8px;font-size:13px}
.expert-listing-dialog .listing-dropzone{display:grid;place-content:center;justify-items:center;gap:6px;width:100%;min-height:132px;border:1px dashed var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1);cursor:pointer}
.expert-listing-dialog .listing-dropzone.dragging{border-color:var(--dsw-alias-brand-primary)}
.expert-listing-dialog .listing-dropzone .upload-glyph{font-size:24px;color:var(--dsw-alias-label-tertiary)}
.expert-listing-dialog .listing-dropzone strong{font-size:15px;font-weight:500}
.expert-listing-dialog .listing-dropzone small{font-size:12px;color:var(--dsw-alias-label-tertiary)}
.expert-listing-dialog .listing-file{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:12px 14px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1)}
.expert-listing-dialog .listing-file-main{display:flex;flex-direction:column;gap:2px;min-width:0}
.expert-listing-dialog .listing-file-main strong{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.expert-listing-dialog .listing-file-main small{font-size:11px;color:var(--dsw-alias-label-tertiary)}
.expert-listing-dialog .listing-file-main .slug{font-family:ui-monospace,SFMono-Regular,Menlo,monospace}
.expert-listing-dialog .visually-hidden{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
.expert-listing-dialog .error{margin:0;color:var(--dsw-alias-state-error-primary);font-size:13px}
.expert-listing-dialog .muted{color:var(--dsw-alias-label-tertiary);font-size:13px}
/* 提交错误固定在内容区与按钮之间，不随表单滚动消失。 */
.expert-listing-dialog .listing-error-banner{flex:none;display:flex;align-items:flex-start;gap:10px;margin:0 24px 12px;padding:10px 14px;border:1px solid color-mix(in srgb,var(--dsw-alias-state-error-primary) 42%,transparent);border-radius:10px;background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 12%,var(--dsw-alias-bg-layer-1));color:var(--dsw-alias-state-error-primary);font-size:13px;line-height:20px;font-weight:500}
.expert-listing-dialog .listing-error-banner::before{content:"!";flex:none;display:grid;place-items:center;width:18px;height:18px;margin-top:1px;border-radius:50%;background:var(--dsw-alias-state-error-primary);color:#fff;font-size:12px;font-weight:700;line-height:1}
.expert-listing-dialog .listing-footer{display:flex;justify-content:flex-end;gap:10px;padding:14px 28px;border-top:1px solid var(--dsw-alias-border-l2)}
.expert-listing-dialog .listing-submit{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-inverted);border-color:var(--dsw-alias-border-l2);font-weight:600}
.expert-listing-dialog button:disabled{opacity:.5;cursor:default}
.wd-dialog.expert-listing-dialog{width:min(880px,calc(100vw - 56px));max-height:min(88vh,900px)}
@media(max-width:640px){.wd-dialog.expert-listing-dialog{width:calc(100vw - 24px);max-height:calc(100dvh - 24px)}.expert-listing-dialog .listing-grid{grid-template-columns:1fr}}
.wd-dialog.sso-dialog{width:min(460px,calc(100vw - 32px));padding:24px}
.sso-dialog .sso-dialog-body{display:flex;flex-direction:column;gap:10px}
.sso-dialog h2{margin:0;font-size:16px;line-height:24px;color:var(--dsw-alias-label-primary)}
.sso-dialog p{margin:0;font-size:13px;line-height:22px;color:var(--dsw-alias-label-secondary)}
.sso-dialog .sso-dialog-actions{display:flex;justify-content:flex-end;gap:10px;margin-top:8px}
${controlsCss}
`;

/**
 * 专家/专家团管理页新增的二级页签与市场卡片样式。
 * 全部限定在 .wd-experts 下，避免与技能、连接器、模型页面的共用组件相互影响。
 */
export const expertsMarketCss = `
@layer workdsh-business {
/* 二级页签：我的 / 市场，样式参照技能管理的 source-tabs + 标题行。 */
.wd-experts .section-head.has-tabs{border-bottom:0;padding-bottom:8px;margin-bottom:0}
.wd-experts .source-tabs{display:flex;gap:26px;margin:0 0 18px;border-bottom:1px solid var(--dsw-alias-border-l2)}
.wd-experts .source-tabs.mine-subtabs{gap:20px;margin-top:-6px;margin-bottom:14px}
.wd-experts .source-tabs.mine-subtabs button{padding:8px 2px;font-size:13px}
.wd-experts .source-tabs button{display:inline-flex;align-items:center;gap:6px;padding:11px 2px;margin-bottom:-1px}
.wd-experts .source-tabs button{border:0;border-bottom:2px solid transparent;border-radius:0;background:transparent;min-height:0;color:var(--dsw-alias-label-secondary)}
.wd-experts .source-tabs button:hover:not(:disabled){background:transparent;color:var(--dsw-alias-label-primary)}
.wd-experts .source-tabs button.active{border-bottom-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-label-primary);font-weight:600}
.wd-experts .source-tabs i{display:inline-grid;place-items:center;min-width:28px;height:22px;padding:0 9px;border-radius:999px;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary);font-size:14px;font-style:normal;font-weight:600;line-height:1;font-variant-numeric:tabular-nums}
.wd-experts .source-tabs button:hover i,.wd-experts .source-tabs button.active i{color:var(--dsw-alias-label-primary)}

/* 筛选行：每组的标签与胶囊同排，窄屏自动换行。 */
.wd-experts .skill-filters{display:flex;flex-wrap:wrap;align-items:center;gap:10px 18px;margin:0 0 18px;min-width:0;max-width:100%}
.wd-experts .filter-group{display:flex;align-items:center;gap:7px;min-width:0;max-width:100%;flex:0 1 auto}
.wd-experts .filter-group.scenes-filter{flex:1 1 260px;min-width:0}
.wd-experts .filter-label{flex:none;font-size:13px;font-weight:600;color:var(--dsw-alias-label-secondary)}
.wd-experts .skill-filters .category-bar{margin:0;min-width:0;gap:5px}
.wd-experts .skill-filters .category-tabs{gap:2px}
.wd-experts .skill-filters .category-tabs button[data-category],.wd-experts .skill-filters .more-btn{min-height:28px;padding:3px 9px;font-size:13px;line-height:20px;border-radius:7px}
.wd-experts .filter-group.scenes-filter .category-bar{flex:1}

/* 胶囊筛选栏与「更多」浮层：交互与技能市场一致。 */
.wd-experts .category-bar{position:relative;display:flex;align-items:center;gap:7px;margin:0 0 18px;min-width:0}
.wd-experts .category-tabs{display:flex;gap:4px;min-width:0;overflow:hidden}
.wd-experts .category-tabs button[data-category],.wd-experts .more-btn{padding:6px 12px;border:0;border-radius:9px;background:transparent;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.wd-experts .category-tabs button[data-category]:hover,.wd-experts .more-btn:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.wd-experts .category-tabs button[data-category].active{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);font-weight:600}
.wd-experts .category-tabs button[hidden],.wd-experts .more-wrap[hidden],.wd-experts .more-panel[hidden]{display:none}
.wd-experts .more-wrap{position:relative;flex:none;display:inline-flex}
.wd-experts .more-btn{display:inline-flex;align-items:center;gap:5px}
.wd-experts .more-btn .more-count{display:inline-grid;place-items:center;min-width:16px;height:16px;padding:0 5px;border-radius:999px;background:var(--dsw-alias-brand-primary);color:#fff;font-size:11px;font-style:normal;font-weight:600;line-height:1}
.wd-experts .more-btn .chev{display:inline-flex;transition:transform .12s ease}
.wd-experts .more-btn.open .chev{transform:rotate(180deg)}
.wd-experts .more-panel{position:absolute;top:calc(100% + 8px);right:0;z-index:30;min-width:168px;padding:8px;border:1px solid var(--dsw-alias-border-l2);border-radius:14px;background:var(--dsw-alias-bg-layer-2);box-shadow:var(--dsw-elevation-panel)}
.wd-experts .more-panel button{display:block;width:100%;padding:9px 12px;text-align:left;white-space:nowrap;border:0;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary)}
.wd-experts .more-panel button:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.wd-experts .more-panel button.active{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary);font-weight:600}

/* 六行卡片：场景行、标签行、操作行都与技能市场同构。 */
.wd-experts .skill-scene{display:block;overflow:hidden;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:18px;text-overflow:ellipsis;white-space:nowrap}
/* 卡片图标对齐技能市场：46px；字母头像是圆形深色底，图片头像为 12px 圆角 + 描边。 */
.wd-experts .card .detail-avatar{display:grid;place-items:center;width:46px;height:46px;flex:none;overflow:hidden;border-radius:50%;background:var(--dsw-alias-bg-layer-3);color:var(--dsw-alias-brand-text);font-size:19px;font-weight:700;line-height:1;text-transform:uppercase}
.wd-experts .card .detail-avatar.has-image{border-radius:12px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1)}
.wd-experts .card .detail-avatar img{display:block;width:100%;height:100%;object-fit:cover}
/* 标签行：由 workdsh-ui 的 TongyunTagScrollRow 接管（单行 + 溢出翻页）；状态标签统一走 TongyunTagSingle。 */
.wd-experts .market-card-foot{display:flex;flex-direction:column;align-items:stretch;gap:8px;margin-top:auto;padding-top:10px}
.wd-experts .market-card-tags{display:flex;flex-wrap:nowrap;align-items:center;gap:6px;min-width:0;overflow:hidden}
.wd-experts .market-card-actions{display:flex;flex-wrap:wrap;align-items:center;justify-content:flex-end;gap:8px}
.wd-experts .market-action{display:inline-flex;align-items:center;justify-content:center;flex:none;min-height:28px;height:28px;padding:0 12px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);font-size:13px;line-height:26px;white-space:nowrap}
.wd-experts .market-action:hover:not(:disabled){background:var(--dsw-alias-bg-layer-3)}
.wd-experts .market-action:disabled{opacity:.45}
.wd-experts .market-action.primary{border-color:var(--dsw-alias-border-l2);background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-inverted);font-weight:600}
.wd-experts .market-action.primary:hover:not(:disabled){border-color:var(--dsw-alias-border-l2);background:#43454a;color:var(--dsw-alias-label-primary-inverted)}
.wd-experts .market-action.danger{border-color:#800000;background:#800000;color:#fff;font-weight:600}
.wd-experts .market-action.danger:hover:not(:disabled){border-color:#800000;background:#800000;color:#fff;opacity:.88}
.wd-experts .market-card-actions .install{min-height:28px;padding:0 12px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-inverted);font-size:13px;font-weight:600;white-space:nowrap}
.wd-experts .market-card-actions .install:hover:not(:disabled){background:#43454a;color:var(--dsw-alias-label-primary-inverted)}
.wd-experts .install:disabled,.wd-experts .summon:disabled{background:var(--dsw-alias-bg-layer-3);border-color:var(--dsw-alias-border-l2);color:var(--dsw-alias-label-dimmed);opacity:.6}

/* 滚动加载的底部提示与哨兵：与技能市场同位置。 */
.wd-experts .market-foot{display:flex;justify-content:center;padding:22px 0 6px;color:var(--dsw-alias-label-tertiary);font-size:12px}
/* 我的申请安装中：与技能页同款 spinner / 进度条。 */
.wd-experts .plus{display:inline-flex;align-items:center;justify-content:center;flex:none;min-height:28px;height:28px;padding:0 12px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2)}
.wd-experts .plus.installing{cursor:default}
.wd-experts .spinner{width:15px;height:15px;border-radius:50%;border:2px solid var(--dsw-alias-border-l2);border-top-color:var(--dsw-alias-brand-primary);animation:wd-expert-spin .7s linear infinite}
.wd-experts .install-bar{position:relative;overflow:hidden;height:3px;margin-top:10px;border-radius:999px;background:var(--dsw-alias-bg-layer-3)}
.wd-experts .install-bar-fill{position:absolute;top:0;bottom:0;left:0;width:40%;border-radius:999px;background:var(--dsw-alias-brand-primary);animation:wd-expert-install 1.2s ease-in-out infinite}
@keyframes wd-expert-spin{to{transform:rotate(360deg)}}
@keyframes wd-expert-install{0%{left:-40%}100%{left:100%}}
}
`;

