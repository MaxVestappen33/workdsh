import { controlsCss, modalCss, tongyunConfirmModalCss } from 'workdsh-ui';
const dialogCss = `${modalCss}\n${tongyunConfirmModalCss}`;

export const libraryCss = `${dialogCss}
${controlsCss}



.wd-library{--bg:var(--dsw-alias-bg-base);--line:var(--dsw-alias-border-l2);--muted:var(--dsw-alias-label-tertiary);--hover:var(--dsw-alias-interactive-bg-hover);--text:var(--dsw-alias-label-primary);display:grid;grid-template-columns:292px minmax(0,1fr)}
.wd-library{height:100%;min-height:0;background:var(--bg);color:var(--text);font:14px/1.5 "PingFang SC","Microsoft YaHei",sans-serif}.wd-library *{box-sizing:border-box}.wd-library button,.wd-library input,.wd-library textarea{font:inherit;color:inherit}
.wd-library-sidebar{display:flex;flex-direction:column;border-right:1px solid var(--line)}
.wd-library-sidebar{min-height:0;background:var(--dsw-alias-bg-base)}.wd-library-sidebar>header{display:flex;align-items:center;gap:10px}.wd-library-sidebar>header{height:70px;padding:0 18px}.wd-library-sidebar h1{margin:0}.wd-library-sidebar h1{font-size:24px}.wd-library-nav-toggle{display:none}.wd-library-nav{display:grid;gap:3px}.wd-library-nav{padding:0 12px 18px}.wd-library-nav button{text-align:left;display:flex;align-items:center;gap:12px;cursor:pointer}.wd-library-nav button{height:42px;padding:0 12px;border:0;border-radius:8px;background:transparent;font-size:15px}.wd-library-nav button:hover,.wd-library-nav button.active{background:var(--hover)}.wd-library-section-title{display:flex;align-items:center;justify-content:space-between}.wd-library-section-title{padding:10px 18px 8px;color:var(--muted)}.wd-library-section-title button{width:28px;cursor:pointer}.wd-library-section-title button{height:28px;border:0;background:transparent;border-radius:6px;font-size:20px}.wd-library-section-title button:hover{background:var(--hover)}
.wd-library-tree{flex:1;overflow:auto}
.wd-library-tree{min-height:0;padding:0 8px 20px}.wd-library-tree-row{display:flex;align-items:center;cursor:pointer;gap:6px}.wd-library-tree-row{height:37px;border-radius:7px;padding-right:6px}.wd-library-tree-row:hover,.wd-library-tree-row.selected{background:var(--hover)}.wd-library-tree-row.disabled{opacity:.52}.wd-library-disclosure,.wd-library-more{cursor:pointer}.wd-library-disclosure,.wd-library-more{border:0;background:transparent}.wd-library-disclosure{width:18px}.wd-library-disclosure{padding:0;color:var(--dsw-alias-label-tertiary)}.wd-library-kind{flex:0 0 22px;width:22px;display:grid;place-items:center}.wd-library-kind{height:22px;border-radius:5px;background:#3778df;color:white;font-size:10px;font-weight:700}.wd-library-kind.kind-folder{background:transparent;font-size:16px}.wd-library-kind.kind-pdf{background:#df4b4b}.wd-library-kind.kind-docx{background:#3478d4}.wd-library-kind.kind-pptx{background:#e7772d}.wd-library-kind.kind-text{background:#7e6bd6}.wd-library-name{min-width:0;flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.wd-library-more{opacity:0;color:var(--dsw-alias-label-tertiary);padding:2px 5px;border-radius:5px}.wd-library-tree-row:hover .wd-library-more,.wd-library-tree-row.selected .wd-library-more{opacity:1}.wd-library-more:hover{background:var(--dsw-alias-interactive-bg-hover)}.wd-library-sidebar footer{border-top:1px solid var(--line)}.wd-library-sidebar footer{padding:14px 18px;color:var(--dsw-alias-label-dimmed);font-size:12px}.wd-library-upload{position:absolute;width:1px;pointer-events:none}.wd-library-upload{height:1px;opacity:0}
.wd-library-content{min-width:0;overflow:auto;position:relative}
.wd-library-content{min-height:0;background:var(--dsw-alias-bg-base)}.wd-library-document-header{position:sticky;top:0;z-index:2;display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid var(--line);backdrop-filter:blur(12px)}.wd-library-document-header{height:64px;padding:0 30px;background:var(--dsw-alias-bg-base)}.wd-library-document-header>div{min-width:0;display:flex;align-items:center;gap:10px}.wd-library-document-header span{max-width:42vw;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.wd-library-document-header span,.wd-library-document-header b{color:var(--dsw-alias-label-tertiary);font-weight:400}.wd-library-document-header strong{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.wd-library-document-header em{font-style:normal}.wd-library-document-header em{color:#e9ad5e;border:1px solid #72552c;border-radius:12px;padding:1px 8px;font-size:12px}.wd-library-head-actions button{cursor:pointer}.wd-library-head-actions button{border:0;background:transparent;border-radius:7px;padding:7px 10px}.wd-library-head-actions button:hover{background:var(--hover)}.wd-library-document-body{height:calc(100% - 64px);min-height:540px;padding:30px clamp(24px,4vw,64px);background:var(--dsw-alias-bg-base)}.wd-library-document-body[data-kind="html"],.wd-library-document-body[data-kind="pptx"]{padding:18px}.wd-library-document-body[data-kind="docx"],.wd-library-document-body[data-kind="pdf"]{padding:24px}
.wd-library-conversion-warning{max-width:920px;margin:0 auto 14px}
.wd-library-conversion-warning{padding:12px 14px;border:1px solid #76532b;border-radius:8px;background:#2d2519;color:#e6bd77}.wd-library-original{max-width:980px;margin:0 auto}.wd-library-original{min-height:calc(100vh - 170px);border:1px solid #d8d8d5;border-radius:3px;background:#fff;padding:48px 64px;color:#272727;box-shadow:0 4px 22px #0005}.wd-library-original.markdown{max-width:960px}.wd-library-original.text{max-width:960px}.wd-library-original pre{margin:0;white-space:pre-wrap;word-break:break-word}.wd-library-original pre{font:15px/1.85 "PingFang SC","Microsoft YaHei",sans-serif}.wd-library-meta{margin-bottom:30px}.wd-library-meta{color:var(--dsw-alias-label-tertiary);font-size:12px}.wd-library-markdown{font:16px/1.85 "PingFang SC","Microsoft YaHei",sans-serif}.wd-library-markdown h1{margin:0 0 30px}.wd-library-markdown h1{font-size:34px;line-height:1.3}.wd-library-markdown h2{margin:38px 0 14px}.wd-library-markdown h2{font-size:26px;line-height:1.4}.wd-library-markdown h3{margin:30px 0 10px}.wd-library-markdown h3{font-size:21px}.wd-library-markdown h4,.wd-library-markdown h5,.wd-library-markdown h6{margin:24px 0 8px}.wd-library-markdown h4,.wd-library-markdown h5,.wd-library-markdown h6{font-size:17px}.wd-library-markdown p{margin:0 0 16px}.wd-library-markdown ul{margin:4px 0 20px}.wd-library-markdown ul{padding-left:26px}.wd-library-markdown li{margin:5px 0}.wd-library-markdown code{padding:2px 5px;border-radius:4px;background:var(--dsw-alias-bg-layer-2);color:#bd3154;font:13px/1.6 ui-monospace,SFMono-Regular,Menlo,monospace}.wd-library-markdown .md-code{overflow:auto}.wd-library-markdown .md-code{padding:18px;border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary)}.wd-library-markdown .md-code code{padding:0;background:transparent;color:inherit}.wd-library-markdown hr{border-top:1px solid var(--dsw-alias-border-l2);margin:30px 0}.wd-library-markdown hr{border:0}.wd-library-pdf,.wd-library-office-preview,.wd-library-html{display:block;width:100%;overflow:hidden}.wd-library-pdf,.wd-library-office-preview,.wd-library-html{height:100%;min-height:calc(100vh - 112px);border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:white}.wd-library-html{border-radius:5px}.wd-library-office-preview>section{height:100%!important;min-height:0!important}.wd-library-document-body[data-kind="docx"] .wd-library-office-preview{max-width:1180px;margin:0 auto}.wd-library-document-body[data-kind="pptx"] .wd-library-office-preview{border-radius:8px}.wd-library-editor{display:flex;flex-direction:column}.wd-library-editor{height:calc(100vh - 132px)}.wd-library-editor-bar{display:flex;align-items:center;gap:12px;margin-bottom:12px}.wd-library-editor-bar span{margin-right:auto}.wd-library-editor-bar span{color:var(--muted)}.wd-library-editor-bar button,.wd-library-welcome button,.wd-library-list-view form button{cursor:pointer}.wd-library-editor-bar button,.wd-library-welcome button{border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);border-radius:7px;padding:7px 13px}.wd-library-editor-bar button.primary{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-inverted);border-color:var(--dsw-alias-border-l2)}.wd-library-diff{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:10px}.wd-library-diff{height:32%;min-height:150px}.wd-library-diff section{min-width:0;display:flex;flex-direction:column;overflow:hidden}.wd-library-diff section{border:1px solid var(--line);border-radius:9px;background:var(--dsw-alias-bg-layer-1)}.wd-library-diff b{border-bottom:1px solid var(--line)}.wd-library-diff b{padding:8px 12px;font-size:12px;color:var(--dsw-alias-label-tertiary)}.wd-library-diff pre{flex:1;overflow:auto;margin:0;white-space:pre-wrap;word-break:break-word}.wd-library-diff pre{padding:12px;font:12px/1.55 ui-monospace,SFMono-Regular,Menlo,monospace}.wd-library-editor textarea{flex:1;width:100%;resize:none}.wd-library-editor textarea{border:1px solid var(--line);border-radius:10px;background:var(--dsw-alias-bg-layer-1);padding:24px;font:14px/1.75 ui-monospace,SFMono-Regular,Menlo,monospace}
.wd-library-welcome{display:grid;place-content:center;justify-items:center;text-align:center}
.wd-library-welcome{height:100%;color:var(--dsw-alias-label-tertiary)}.wd-library-welcome-icon{width:58px;display:grid;place-items:center}.wd-library-welcome-icon{height:58px;border-radius:14px;background:var(--dsw-alias-bg-layer-2);font-size:27px}.wd-library-welcome h2{margin:18px 0 2px}.wd-library-welcome h2{color:var(--dsw-alias-label-primary)}.wd-library-welcome p{margin:0 0 20px}.wd-library-list-view{max-width:900px;margin:0 auto}.wd-library-list-view{padding:58px 44px}.wd-library-list-view h2{margin:0 0 22px}.wd-library-list-view h2{font-size:28px}.wd-library-list-view form{display:flex;gap:10px;margin-bottom:10px}.wd-library-list-view :is(input,.wd-form-input){flex:1}.wd-library-list-view input{background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);border-radius:9px;padding:11px 14px;outline:none}.wd-library-list-view input:focus{border-color:var(--dsw-alias-border-l2)}.wd-library-filters{display:flex;gap:8px;align-items:center;margin-bottom:22px}.wd-library-filters select,.wd-library-filters label{border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-tertiary);padding:7px 10px}.wd-library-filters label{display:flex;align-items:center;gap:7px}.wd-library-filters :is(input,.wd-form-input){width:130px}.wd-library-filters input{border:0;padding:0;background:transparent}.wd-library-results{border-top:1px solid var(--line)}.wd-library-results>button{width:100%;display:flex;align-items:center;gap:12px;border-bottom:1px solid var(--line);text-align:left;cursor:pointer}.wd-library-results>button{padding:14px 8px;border:0;background:transparent}.wd-library-results>button:hover{background:var(--dsw-alias-bg-layer-1)}.wd-library-results>button>span:nth-child(2){display:grid;gap:3px;min-width:0;flex:1}.wd-library-results strong{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.wd-library-results small{color:var(--dsw-alias-label-tertiary)}.wd-library-excerpt{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:680px}.wd-library-excerpt{color:var(--dsw-alias-label-tertiary);font-size:12px}.wd-library-results i{font-style:normal}.wd-library-results i{color:var(--dsw-alias-label-dimmed);font-size:20px}.wd-library-state{margin:40px auto;max-width:620px;text-align:center}.wd-library-state{padding:32px;border:1px dashed var(--dsw-alias-border-l2);border-radius:12px;color:var(--dsw-alias-label-tertiary)}
.wd-library-popover{position:fixed;z-index:20;width:196px}
.wd-library-popover{padding:6px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-2);box-shadow:0 14px 38px rgba(0,0,0,.42)}.wd-library-popover button{display:block;width:100%;text-align:left;cursor:pointer}.wd-library-popover button{border:0;background:transparent;border-radius:6px;padding:9px 10px}.wd-library-popover button:hover{background:var(--dsw-alias-interactive-bg-hover)}.wd-library-popover button.danger{color:#ff7979}.wd-library-popover hr{border-top:1px solid var(--dsw-alias-border-l2);margin:5px}.wd-library-popover hr{border:0}.wd-library-toast{position:fixed;top:76px;right:24px;z-index:15;max-width:440px}.wd-library-toast{padding:11px 16px;border-radius:8px;background:#21382c;color:#a9e5c3;box-shadow:0 8px 30px var(--dsw-alias-bg-mask-2)}.wd-library-toast.error{background:#452424;color:#ffb0b0}.wd-dialog.library-action-dialog,.wd-dialog.library-move-dialog{width:min(500px,calc(100vw - 48px))}.wd-dialog.library-action-dialog,.wd-dialog.library-move-dialog{padding:28px}.library-action-dialog h2,.library-move-dialog h2{margin:0 40px 8px 0}.library-action-dialog h2,.library-move-dialog h2{font-size:20px}.library-action-dialog p,.library-move-dialog p{margin:0 0 22px}.library-action-dialog p,.library-move-dialog p{color:var(--dsw-alias-label-tertiary)}.library-action-dialog label{display:grid;gap:8px}.library-action-dialog label{color:var(--dsw-alias-label-secondary)}.library-action-dialog :is(input,.wd-form-input){width:100%}.library-action-dialog input{height:42px;padding:0 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);outline:none}.library-action-dialog input:focus{border-color:#7c9ee8;box-shadow:0 0 0 2px #4269b844}.library-dialog-actions{display:flex;justify-content:flex-end;gap:9px;margin-top:24px}.library-dialog-actions button{min-width:78px;cursor:pointer}.library-dialog-actions button{border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);padding:8px 16px}.library-dialog-actions button.primary{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-inverted);border-color:var(--dsw-alias-border-l2)}.library-dialog-actions button.danger{background:#b94242;border-color:#b94242;color:var(--dsw-alias-label-primary)}.library-move-targets{overflow:auto;display:grid;gap:4px}.library-move-targets{max-height:45vh}.library-move-targets button{display:flex;align-items:center;gap:9px;width:100%;text-align:left;cursor:pointer}.library-move-targets button{border:0;border-radius:7px;background:transparent;color:var(--dsw-alias-label-primary);padding:10px}.library-move-targets button:hover{background:var(--dsw-alias-interactive-bg-hover)}.library-move-targets span{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.library-move-targets i{font-style:normal}.library-move-targets i{color:var(--dsw-alias-label-tertiary)}
@media(max-width:760px){.wd-library{grid-template-columns:1fr}.wd-library-sidebar{display:none}.wd-library-document-body{padding:18px}.wd-library-list-view{padding:28px 18px}.wd-library-nav-toggle{display:block}}
.wd-cloud-view{max-width:980px;padding:20px 18px 30px}
.wd-cloud-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;margin-bottom:14px}
.wd-cloud-head h2{margin:0;font-size:22px;letter-spacing:-.01em}
.wd-cloud-head p{margin:4px 0 0;font-size:12px;color:var(--dsw-alias-label-tertiary)}
.wd-cloud-quota{display:flex;align-items:center;gap:10px;margin-bottom:14px;padding:9px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:9px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-tertiary);font-size:12px}
.wd-cloud-quota>span{font-weight:650;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.wd-cloud-quota-track{flex:1;min-width:80px;height:6px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);overflow:hidden}
.wd-cloud-quota-track>i{display:block;height:100%;border-radius:inherit;background:linear-gradient(90deg,#4cb87f,#16803c)}
.wd-cloud-quota b{font-weight:600;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.wd-search-form{display:flex;align-items:center;gap:8px;margin:0 0 10px}
.wd-library-list-view form.wd-search-form{display:flex;align-items:center;gap:8px;margin:0 0 10px}
.wd-search{flex:1;min-width:0;display:flex;align-items:center;gap:7px;height:36px;padding:0 12px;border:0.5px solid rgba(0,0,0,.12);border-radius:12px;background:transparent;transition:border-color .15s}
.wd-search:focus-within{border-color:#4176e6;box-shadow:none}
.wd-search svg{width:14px;height:14px;color:#adb2b8;flex:0 0 auto}
.wd-search input{flex:1;min-width:0;height:100%;padding:0;border:0;outline:0;background:transparent;font:inherit;font-size:14px;color:var(--dsw-alias-label-primary)}
.wd-search input::placeholder{color:#adb2b8}
.wd-cloud-view .wd-library-filters{margin-bottom:12px;flex-wrap:wrap}
.wd-cloud-toolbar{display:flex;align-items:center;gap:8px;margin-bottom:10px}
.wd-cloud-view .wd-cloud-toolbar .wd-search-form{flex:1;min-width:220px;margin:0}
.wd-cloud-toolbar button.wd-cloud-action-btn{display:inline-flex;align-items:center;justify-content:center;height:36px;padding:0 14px;border:1px solid #101828;border-radius:8px;background:#101828;color:#fff;font:inherit;font-size:13px;font-weight:500;line-height:1;white-space:nowrap;cursor:pointer;vertical-align:middle}
.wd-cloud-toolbar button.wd-cloud-action-btn:hover:not(:disabled){background:#1d2939;border-color:#1d2939}
.wd-cloud-toolbar button.wd-cloud-action-btn:disabled{opacity:.5;cursor:not-allowed}
.wd-cloud-action-wrap{position:relative;display:inline-flex;vertical-align:middle}
.wd-cloud-action-wrap button:disabled{pointer-events:none}
.wd-cloud-action-wrap[data-tip]::after{content:attr(data-tip);position:absolute;top:calc(100% + 8px);left:50%;transform:translateX(-50%);z-index:30;padding:6px 9px;border-radius:6px;background:rgba(16,24,40,.94);color:#fff;font-size:12px;font-weight:400;line-height:1.3;white-space:nowrap;opacity:0;pointer-events:none;transition:opacity .12s ease;box-shadow:0 6px 18px rgba(16,24,40,.18)}
.wd-cloud-action-wrap[data-tip]:hover::after{opacity:1}
.wd-cloud-field{display:inline-flex;align-items:center;gap:6px}
/* 覆盖 .wd-library-filters label 的边框，让 label 与「上传时间：」一致。 */
.wd-cloud-view .wd-library-filters label.wd-cloud-field{border:0;background:transparent;padding:0;gap:6px}
.wd-cloud-field-label{white-space:nowrap;color:var(--dsw-alias-label-tertiary);font-size:12px}
/* Modal 渲染在 .wd-library-list-view 内，会被其 form{display:flex} 挤成横排；恢复普通弹窗排版。 */
.wd-cloud-view .library-action-dialog form{display:block;margin:0}
.wd-cloud-range{display:flex;align-items:center;gap:6px;white-space:nowrap;color:var(--dsw-alias-label-tertiary);font-size:12px}
.wd-cloud-range-clear{cursor:pointer;height:36px;padding:0 10px;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:transparent;color:var(--dsw-alias-label-tertiary);font-size:12px;white-space:nowrap}
.wd-cloud-range-clear:hover{color:var(--dsw-alias-label-primary);border-color:#b9c2cf}
.wd-cloud-error{margin-bottom:14px;padding:10px 14px;border:1px solid #734040;border-radius:8px;background:#3a2323;color:#ffb0b0;font-size:13px}
.wd-cloud-head-actions{display:flex;align-items:center;gap:8px;flex:0 0 auto}
/* .wd-library button 的 color:inherit 会覆盖 primary 按钮的白色文字，这里按同一优先级补回。 */
.wd-cloud-head-actions button{color:var(--dsw-alias-label-primary-inverted)}
.wd-cloud-file-input{display:none}
.wd-cloud-uploads{margin-bottom:14px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:9px;background:var(--dsw-alias-bg-layer-1);font-size:12px}
.wd-cloud-uploads-head{display:flex;align-items:center;gap:10px;margin-bottom:6px;color:var(--dsw-alias-label-secondary)}
.wd-cloud-uploads-head>span:first-child{font-weight:650}
.wd-cloud-uploads-count{margin-left:auto;color:var(--dsw-alias-label-tertiary)}
.wd-cloud-uploads-clear{cursor:pointer;border:0;background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;padding:0 2px}
.wd-cloud-uploads-clear:hover{color:var(--dsw-alias-label-primary)}
.wd-cloud-uploads ul{list-style:none;margin:0;padding:0;display:grid;gap:4px}
.wd-cloud-uploads li{display:flex;align-items:center;gap:10px;min-width:0;color:var(--dsw-alias-label-secondary)}
.wd-cloud-uploads-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600;color:var(--dsw-alias-label-primary)}
.wd-cloud-uploads-size{flex:0 0 auto;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}
.wd-cloud-uploads-status{flex:0 0 auto;max-width:360px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-tertiary)}
.wd-cloud-uploads li[data-status="done"] .wd-cloud-uploads-status{color:#16803c}
.wd-cloud-uploads li[data-status="failed"] .wd-cloud-uploads-status{color:#b42318}
.wd-cloud-uploads-retry{cursor:pointer;flex:0 0 auto;border:1px solid var(--dsw-alias-border-l2);border-radius:6px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-secondary);padding:2px 8px;font-size:11px}
.wd-cloud-uploads-retry:hover:not(:disabled){border-color:#b9c2cf}
.wd-cloud-uploads-retry:disabled{opacity:.45;cursor:not-allowed}
.wd-cloud-uploads-track{margin-top:8px;height:4px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);overflow:hidden}
.wd-cloud-uploads-track>i{display:block;height:100%;border-radius:inherit;background:#4176e6;transition:width .2s ease}
.wd-cloud-clear{cursor:pointer;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;background:transparent;color:var(--dsw-alias-label-tertiary);padding:7px 10px}
.wd-cloud-panel{border:1px solid var(--dsw-alias-border-l2);border-radius:10px;overflow:hidden;margin-top:2px;background:var(--dsw-alias-bg-base)}
.wd-cloud-table-wrap{overflow-x:auto}
.wd-cloud-table{width:100%;border-collapse:collapse;font-size:12.5px}
.wd-cloud-table th{text-align:center;font-size:11.5px;font-weight:600;color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-1);padding:9px 10px;border-bottom:1px solid var(--dsw-alias-border-l2);white-space:nowrap}
.wd-cloud-table th.col-no{width:44px}
.wd-cloud-table th.col-check,.wd-cloud-table td.col-check{width:34px;padding-right:0;text-align:center}
.wd-cloud-check{width:14px;height:14px;cursor:pointer;accent-color:#4176e6}
.wd-cloud-check:disabled{cursor:not-allowed;opacity:.5}
.wd-cloud-delete-error{margin-bottom:12px;padding:8px 10px;border:1px solid #f3c2bd;border-radius:7px;background:#fef3f2;color:#b42318;font-size:12px}
.wd-cloud-dialog-error{margin:0 0 10px;color:#b42318;font-size:12px}
.wd-cloud-table td{text-align:center}
.wd-cloud-table th.col-actions{text-align:center}
.wd-cloud-table th.col-sort button{display:inline-flex;align-items:center;gap:5px;border:0;background:transparent;padding:0;font:inherit;color:inherit;cursor:pointer;line-height:1}
.wd-cloud-table th.col-sort button:hover{color:var(--dsw-alias-label-primary)}
.wd-cloud-table th.col-sort button:hover .wd-sort-icon{--wd-sort-idle:#98a2b3}
.wd-cloud-table th.col-sort.active button{color:var(--dsw-alias-label-primary)}
.wd-sort-icon{--wd-sort-idle:#c9ced6;flex:0 0 auto;display:block;width:10px;height:12px;overflow:visible;transition:color .15s ease}
.wd-sort-icon path{fill:var(--wd-sort-idle);transition:fill .15s ease}
.wd-sort-icon path.on{fill:#4176e6}
.wd-cloud-table td{padding:9px 10px;border-bottom:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary);vertical-align:middle;white-space:nowrap}
.wd-cloud-table tbody tr:last-child td{border-bottom:0}
.wd-cloud-table tbody tr:hover td{background:var(--dsw-alias-bg-layer-1)}
.wd-cloud-table td.col-no{color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}
.wd-cloud-table td.col-name{min-width:180px;max-width:280px;text-align:left}
.wd-cloud-table td.col-sort{font-variant-numeric:tabular-nums}
.wd-cloud-table td.col-actions{text-align:right}
.wd-cloud-name{display:flex;align-items:center;justify-content:flex-start;gap:8px;min-width:0}
.wd-cloud-tile{flex:0 0 auto;display:grid;place-items:center;width:24px;height:27px;border:1px solid #d6deea;border-radius:4px;background:#f8fafc;color:#2f5fa8;font-size:6.5px;font-weight:800;letter-spacing:.02em}
.wd-cloud-filename{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600;color:var(--dsw-alias-label-primary)}
.wd-cloud-rename-input{width:100%;min-width:170px;height:26px;padding:0 7px;border:1px solid #4176e6;border-radius:6px;background:var(--dsw-alias-bg-base);font:inherit;font-weight:600;color:var(--dsw-alias-label-primary);outline:none;box-shadow:0 0 0 3px #4176e61f}
.wd-cloud-src{display:inline-flex;align-items:center;gap:4px;font-size:10.5px;font-weight:600;border-radius:999px;padding:1px 8px;white-space:nowrap}
.wd-cloud-src.chat{color:#1849a9;background:#eef4ff}
.wd-cloud-src.lib{color:#475467;background:#eef0f3}
.wd-cloud-row-actions{display:inline-flex;gap:4px;justify-content:center}
.wd-cloud-row-actions button{cursor:pointer;border:1px solid var(--dsw-alias-border-l2);border-radius:7px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-secondary);padding:3px 9px;font-size:11.5px;white-space:nowrap}
.wd-cloud-row-actions button:hover{background:var(--dsw-alias-interactive-bg-hover);border-color:#b9c2cf}
.wd-cloud-row-actions button.primary{background:#0f1115;border-color:#0f1115;color:#fff}
.wd-cloud-row-actions button.primary:hover{background:#2a2f36;border-color:#2a2f36}
.wd-cloud-row-actions button.danger:hover{color:#b42318;border-color:#f3c2bd;background:#fef3f2}
.wd-cloud-row-actions button:disabled{opacity:.45;cursor:not-allowed}
.wd-cloud-pager{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:9px 12px;border-top:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-tertiary);font-size:11.5px}
.wd-cloud-pager>div{display:flex;align-items:center;gap:5px}
.wd-cloud-pager button{min-width:26px;height:26px;padding:0 6px;cursor:pointer;border:1px solid var(--dsw-alias-border-l2);border-radius:6px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-secondary);font-size:11.5px}
.wd-cloud-pager button:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover);border-color:#b9c2cf}
.wd-cloud-pager button.active{background:#eef4ff;border-color:#9dbcf5;color:#1849a9;font-weight:700}
.wd-cloud-pager button:disabled{opacity:.45;cursor:not-allowed}
.wd-cloud-pager-slot{display:inline-flex;align-items:center;gap:5px}
.wd-cloud-pager-gap{color:var(--dsw-alias-label-tertiary);padding:0 2px}
.wd-cloud-preview-overlay{position:fixed;inset:0;z-index:1200;display:flex;align-items:center;justify-content:center;padding:24px;background:rgba(15,20,35,.46)}
.wd-cloud-preview{width:min(1040px,94vw);height:min(80vh,820px);display:flex;flex-direction:column;border:1px solid var(--dsw-alias-border-l2);border-radius:12px;background:var(--dsw-alias-bg-base);overflow:hidden;box-shadow:0 24px 60px rgba(8,12,30,.28)}
.wd-cloud-preview.fullscreen{width:calc(100vw - 32px);height:calc(100vh - 32px)}
.wd-cloud-preview-head{display:flex;align-items:center;gap:10px;padding:10px 12px;border-bottom:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1)}
.wd-cloud-preview-crumbs{display:flex;align-items:center;gap:6px;min-width:0;color:var(--dsw-alias-label-tertiary);font-size:12px}
.wd-cloud-preview-crumbs>b{font-weight:400}
.wd-cloud-preview-crumbs>strong{color:var(--dsw-alias-label-primary);font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wd-cloud-preview-actions{margin-left:auto;display:flex;align-items:center;gap:2px;flex:0 0 auto}
.wd-cloud-preview-actions button:not(.wd-cloud-tag-btn){cursor:pointer;border:0;background:transparent;border-radius:6px;padding:5px 8px;font-size:12px;color:var(--dsw-alias-label-secondary)}
.wd-cloud-preview-actions button:not(.wd-cloud-tag-btn):hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.wd-cloud-preview-actions button:disabled{opacity:.45;cursor:not-allowed}
.wd-cloud-tag-btn{display:inline-flex;border:0;background:transparent;padding:0;border-radius:8px;cursor:pointer}
.wd-cloud-tag-btn:disabled{cursor:not-allowed;opacity:.55}
.wd-cloud-tag-btn .wd-tag-single{height:24px;padding:0 10px;font-size:12px;box-sizing:border-box}
.wd-cloud-tag-btn:hover:not(:disabled) .wd-tag-single{filter:brightness(.96)}
.wd-cloud-preview-close{font-size:14px;line-height:1}
.wd-cloud-preview-meta{display:flex;flex-wrap:wrap;gap:10px;padding:7px 12px;border-bottom:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-tertiary);font-size:11.5px;background:var(--dsw-alias-bg-base)}
.wd-cloud-preview-body{flex:1;min-height:0;max-height:none;overflow:auto;background:var(--dsw-alias-bg-layer-1);display:flex;flex-direction:column}
.wd-cloud-preview-body[data-kind="pdf"],.wd-cloud-preview-body[data-kind="html"]{background:var(--dsw-alias-bg-base)}
.wd-cloud-preview-frame{flex:1;width:100%;min-height:0;border:0;background:#fff}
.wd-cloud-preview-office{flex:1;min-height:0;overflow:auto;background:#fff}
.wd-cloud-preview-office>section{height:100%!important;min-height:0!important}
.wd-cloud-preview-paper{padding:18px 20px;background:#fff;color:#272727;min-height:100%}
.wd-cloud-preview-note{margin:0 0 14px;padding-bottom:10px;border-bottom:1px solid #ececf0;color:#8a8f99;font-size:12px}
.wd-cloud-preview-text{margin:0;white-space:pre-wrap;word-break:break-word;font:13px/1.8 "PingFang SC","Microsoft YaHei",sans-serif}
.wd-cloud-preview-paper .wd-library-markdown{font-size:13.5px;line-height:1.8}
.wd-cloud-preview-paper .wd-library-markdown h1{font-size:22px;margin:0 0 14px}
.wd-cloud-preview-paper .wd-library-markdown h2{font-size:18px;margin:22px 0 10px}
.wd-cloud-preview-paper .wd-library-markdown h3{font-size:15px;margin:18px 0 8px}
.wd-cloud-preview-paper .wd-library-markdown h4,.wd-cloud-preview-paper .wd-library-markdown h5,.wd-cloud-preview-paper .wd-library-markdown h6{font-size:14px;margin:14px 0 6px}
.wd-cloud-preview-paper .wd-library-markdown p{margin:0 0 12px}
.wd-cloud-preview-paper .wd-library-markdown ul{padding-left:20px;margin:4px 0 14px}
.wd-cloud-preview-paper .wd-library-markdown code{background:#f2f4f7;color:#bd3154}
.wd-cloud-preview-paper .wd-library-markdown .md-code{background:#f7f8fa;color:#272727}
.wd-cloud-preview-image{flex:1;display:flex;align-items:center;justify-content:center;padding:16px;min-height:0}
.wd-cloud-preview-image img{max-width:100%;max-height:100%;object-fit:contain;border-radius:6px;background:#fff;box-shadow:0 2px 10px rgba(16,24,40,.08)}
.wd-cloud-preview-state{padding:42px 20px;text-align:center;color:var(--dsw-alias-label-tertiary);font-size:13px}
.wd-cloud-preview-state.error{color:#b42318}
@media(max-width:760px){
 .wd-cloud-preview-overlay{padding:12px}
 .wd-cloud-preview{width:100%;height:calc(100vh - 24px)}
}



`;

/** 对话页结果物卡片动作、本次产物工具条与选择文件弹窗（与云端资料库页面共用同一套视觉）。 */
export const cloudActionsCss = `${tongyunConfirmModalCss}
.wd-cua{display:inline-flex;align-items:center;flex:0 0 auto;margin-left:8px;position:relative;z-index:6}
.wd-cua[data-disabled="true"]{cursor:not-allowed}
.wd-cua[data-disabled="true"] .wd-cua-btn{pointer-events:none}
.wd-cua-btn{position:relative;width:28px;height:28px;padding:0;border:1px solid #e4e7ec;border-radius:7px;background:#fff;color:#475467;display:inline-grid;place-items:center;cursor:pointer;transition:background .15s,border-color .15s,color .15s;font:inherit}
.wd-cua-btn:hover{background:#f8fafc;border-color:#c7d0dc}
.wd-cua-btn:active{background:#f1f3f6}
.wd-cua-btn svg{width:15px;height:15px}
.wd-cua-btn[data-state="loading"],.wd-cua-btn[data-state="uploadable"],.wd-cua-btn[data-state="uploading"]{color:#175cd3;border-color:#cfdcf5;background:#f7faff}
.wd-cua-btn[data-state="loading"]{cursor:progress}
.wd-cua-btn[data-state="uploadable"]:hover,.wd-cua-btn[data-state="uploading"]:hover{background:#eef4ff;border-color:#9dbcf5}
.wd-cua-btn[data-state="uploaded"]{color:#16803c;border-color:#b7e1c8;background:#e9f7ef;cursor:pointer}
.wd-cua-btn[data-state="uploaded"]:hover{background:#d9f0e3;border-color:#8fceb2}
.wd-cua-btn[data-state="clouded"]{color:#475467;border-color:#d7e0ee;background:#f4f7fb;cursor:pointer}
.wd-cua-btn[data-state="clouded"]:hover{background:#e8eef8;border-color:#bcc9dd}
.wd-cua-btn[data-state="failed"]{color:#b42318;border-color:#f3c2bd;background:#fef3f2}
.wd-cua-btn[data-state="failed"]:hover{background:#fee7e4;border-color:#e9a49c}
.wd-cua-btn[data-state="overlimit"],.wd-cua-btn[data-state="offline"]{color:#b0b8c4;border-color:#e4e7ec;background:#fafbfc;cursor:not-allowed}
.wd-cua-btn[data-state="overlimit"]:hover,.wd-cua-btn[data-state="offline"]:hover{background:#fafbfc;border-color:#e4e7ec}
.wd-cua-btn:disabled{cursor:not-allowed}
.wd-cua-spin{width:13px;height:13px;border-radius:50%;border:2px solid #cfdcf5;border-top-color:#175cd3;animation:wd-cua-spin .8s linear infinite}
@keyframes wd-cua-spin{to{transform:rotate(360deg)}}
.wd-cua-ring{width:15px;height:15px;border-radius:50%;background:conic-gradient(#175cd3 calc(var(--p,0) * 1%),#e0e5ec 0);display:grid;place-items:center;flex:0 0 auto}
.wd-cua-ring::after{content:"";width:9px;height:9px;border-radius:50%;background:#fff}
.wd-cua-cancel{position:absolute;right:-5px;top:-5px;width:13px;height:13px;border-radius:50%;background:#fff;border:1px solid #d0d5dd;color:#667085;display:grid;place-items:center;font-size:9px;line-height:1;box-shadow:0 1px 3px rgba(16,24,40,.12)}
.wd-cua-btn[data-state="uploading"]:hover .wd-cua-cancel{color:#b42318;border-color:#f3c2bd}
.wd-cua-tip{position:fixed;z-index:9999;background:#101828;color:#fff;font-size:11px;font-weight:500;line-height:1.4;padding:5px 8px;border-radius:6px;white-space:nowrap;pointer-events:none;box-shadow:0 4px 12px rgba(16,24,40,.18);transform:translate(-100%,-100%)}
.wd-cua-tip::after{content:"";position:absolute;right:11px;top:100%;border:5px solid transparent;border-top-color:#101828}
.wd-cua-menu{position:fixed;z-index:9998;min-width:170px;padding:6px;border:1px solid #e4e7ec;border-radius:9px;background:#fff;box-shadow:0 12px 32px rgba(16,24,40,.18);transform:translateX(-100%)}
.wd-cua-menu button{display:block;width:100%;text-align:left;border:0;background:transparent;border-radius:6px;padding:8px 10px;font:12.5px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;color:#344054;cursor:pointer}
.wd-cua-menu button:hover{background:#f2f4f7}
.wd-cua-menu button.danger{color:#b42318}
.wd-cua-menu button.danger:hover{background:#fef3f2}
.wd-cua-confirm-error{margin-bottom:12px;padding:8px 10px;border:1px solid #f3c2bd;border-radius:7px;background:#fef3f2;color:#b42318;font-size:12px}

.wd-cloud-tail-wrap{display:flex;flex-direction:column;font:12px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;color:#475467}
.wd-cloud-tail{display:flex;align-items:center;gap:8px;padding:8px 9px;border:1px solid #e4e7ec;background:#fbfcfd;border-radius:9px;flex-wrap:wrap}
.wd-cloud-tail-label{font-size:12px;color:#475467;font-weight:650}
.wd-cloud-tail-label span{color:#98a2b3;font-weight:500;margin-left:4px}
.wd-cloud-tail-spacer{flex:1}
.wd-cloud-tail-note{font-size:11px;color:#98a2b3}
.wd-cloud-tail-note[data-state="unconnected"]{color:#b42318}
.wd-cloud-tail-summary{margin-top:8px;font-size:11px;color:#98a2b3;min-height:17px}
.wd-cloud-tail-summary.no{color:#b42318}
.wd-cloud-confirm{position:fixed;z-index:9999;width:270px;padding:14px;border:1px solid #e4e7ec;border-radius:10px;background:#fff;box-shadow:0 14px 36px rgba(16,24,40,.2);transform:translateX(-100%);text-align:left}
.wd-cloud-confirm-title{margin-bottom:4px;font:650 12.5px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;color:#101828}
.wd-cloud-confirm-text{margin-bottom:12px;font-size:12px;line-height:1.5;color:#667085}
.wd-cloud-confirm-actions{display:flex;justify-content:flex-end;gap:8px}
.wd-cloud-mini{display:inline-flex;align-items:center;gap:5px;height:27px;padding:0 10px;border-radius:7px;border:1px solid #d0d5dd;background:#fff;color:#344054;font:650 11.5px/1 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;cursor:pointer;transition:background .15s,border-color .15s,transform .15s;white-space:nowrap}
.wd-cloud-mini:hover{background:#f6f8fa;border-color:#b9c2cf}
.wd-cloud-mini:active{transform:translateY(1px)}
.wd-cloud-mini.primary{background:#175cd3;border-color:#175cd3;color:#fff}
.wd-cloud-mini.primary:hover{background:#1249a8;border-color:#1249a8}
.wd-cloud-tail .wd-cloud-mini.primary{margin-left:0}
.wd-cloud-mini:disabled{opacity:.55;cursor:not-allowed;transform:none}
.wd-cloud-mini svg{width:13px;height:13px}

.wd-cloud-modal.wd-cloud-modal{gap:0;padding:0;width:min(640px,100%);max-height:100%;border-radius:12px;background:#fff;overflow:hidden}
.wd-cloud-modal-inner{display:flex;flex-direction:column;min-height:0;max-height:min(86vh,calc(100vh - 48px));width:100%;background:#fff;color:#1b1f24;font:13px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
.wd-cloud-modal-head{display:flex;align-items:flex-start;gap:12px;padding:15px 17px 13px;border-bottom:1px solid #e4e7ec}
.wd-cloud-modal-head h3{margin:0;font-size:15px;font-weight:650}
.wd-cloud-modal-head p{margin:3px 0 0;font-size:11.5px;color:#6b7280}
.wd-cloud-modal-close{margin-left:auto;flex:0 0 auto;width:26px;height:26px;border:0;background:transparent;border-radius:6px;color:#98a2b3;cursor:pointer;display:grid;place-items:center;font-size:13px;line-height:1}
.wd-cloud-modal-close:hover{background:#f2f4f7;color:#475467}
.wd-cloud-modal-close:disabled{opacity:.45;cursor:not-allowed}
.wd-cloud-modal-tools{display:flex;align-items:center;gap:10px;padding:9px 17px;border-bottom:1px solid #eef0f3;background:#fbfcfd;font-size:11.5px;color:#475467}
.wd-cloud-check{display:inline-flex;align-items:center;gap:6px;cursor:pointer;user-select:none;color:#475467}
.wd-cloud-check input,.wd-cloud-row-check{width:14px;height:14px;accent-color:#175cd3;margin:0;cursor:pointer}
.wd-cloud-row-check:disabled,.wd-cloud-check input:disabled{cursor:not-allowed;opacity:.5}
.wd-cloud-tools-right{margin-left:auto;color:#98a2b3}
.wd-cloud-modal-rows{overflow:auto;padding:4px 8px;min-height:0}
.wd-cloud-file-row{display:grid;grid-template-columns:22px 1fr auto;gap:8px;align-items:center;padding:9px;border-radius:8px}
.wd-cloud-file-row:hover{background:#f8fafc}
.wd-cloud-file-row+.wd-cloud-file-row{border-top:1px solid #f2f4f7}
.wd-cloud-row-main{min-width:0}
.wd-cloud-row-name{font-size:12.5px;font-weight:650;color:#182230;display:flex;align-items:center;gap:7px;min-width:0}
.wd-cloud-row-name span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wd-cloud-row-meta{font-size:10.5px;color:#98a2b3;margin-top:1px}
.wd-cloud-row-side{display:flex;align-items:center;gap:8px;justify-content:flex-end;min-width:124px}
.wd-cloud-row-bar{width:92px;height:5px;border-radius:999px;background:#e8ecf1;overflow:hidden}
.wd-cloud-row-bar i{display:block;height:100%;width:0;background:#175cd3;border-radius:inherit;transition:width .2s linear}
.wd-cloud-row-bar.done i{background:#32a46b}
.wd-cloud-row-bar.fail i{background:#e06a5f}
.wd-cloud-row-status{font-size:11px;font-weight:650;color:#667085;min-width:46px;text-align:right;white-space:nowrap}
.wd-cloud-row-status.ok{color:#16803c}
.wd-cloud-row-status.no{color:#b42318}
.wd-cloud-link{border:0;background:transparent;color:#175cd3;font-size:11px;font-weight:650;cursor:pointer;padding:2px 3px;border-radius:4px}
.wd-cloud-link:hover{background:#eff8ff}
.wd-cloud-modal-foot{display:flex;align-items:center;gap:9px;padding:12px 17px;border-top:1px solid #e4e7ec;background:#fbfcfd}
.wd-cloud-foot-summary{font-size:11.5px;color:#475467}
`;
