/** Carrier connection UI only; login and all product features remain in the Profile/server. */

/** Carrier brand mark. The Carrier workspace cannot import workdsh-ui, so the packaged application artwork is inlined here as well. */
const BRAND_MARK = '<svg viewBox="22 22 214 214" aria-hidden="true" focusable="false">'
  + '<defs>'
  + '<linearGradient id="workdsh-mark-cool" x1="0.12" y1="0.02" x2="0.5" y2="1"><stop offset="0" stop-color="#D6F8FE"/><stop offset="0.26" stop-color="#8FDBFA"/><stop offset="0.58" stop-color="#3E82F8"/><stop offset="1" stop-color="#2138CE"/></linearGradient>'
  + '<linearGradient id="workdsh-mark-warm" x1="0.85" y1="0.06" x2="0.22" y2="0.94"><stop offset="0" stop-color="#FBB8F7"/><stop offset="0.38" stop-color="#D97BF7"/><stop offset="0.72" stop-color="#9B3FEE"/><stop offset="1" stop-color="#6B27D6"/></linearGradient>'
  + '<linearGradient id="workdsh-mark-warm-top" x1="0.55" y1="0.2" x2="1" y2="0.8"><stop offset="0" stop-color="#F9AEF6"/><stop offset="0.6" stop-color="#C86BF4"/><stop offset="1" stop-color="#7B34E4"/></linearGradient>'
  + '</defs>'
  + '<circle cx="128" cy="128" r="106" fill="url(#workdsh-mark-cool)"/>'
  + '<path d="M174 126C178 130 188 136 191 152C194 174 178 200 152 216C138 226 122 230 116 226C100 224 76 214 56 198C40 185 30 168 31 166C45 178 68 192 90 195C116 197 142 184 158 165C170 150 173 133 174 126Z" fill="url(#workdsh-mark-warm)"/>'
  + '<path d="M177 63C196 62 218 72 228 90C238 108 238 132 227 142C218 149 204 148 201 158C199 148 196 128 180 106C168 90 160 88 157 88C162 82 170 72 177 63Z" fill="url(#workdsh-mark-warm-top)"/>'
  + '<path d="M148 53C170 48 196 54 210 68C198 61 178 59 166 61C150 64 134 76 127 88C140 92 166 96 178 107C189 118 185 142 175 158C165 174 146 183 129 184C109 185 88 171 78 149C68 127 72 101 90 81C108 61 128 56 148 53Z" fill="#050B22"/>'
  + '</svg>'

export function connectionEntryHtml(portal: string, managed: boolean = false, enterpriseAvailable = true): string {
  const escaped = portal.replace(/[&<>"']/g, value => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[value]!)
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; form-action workdsh:; base-uri 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>警务助手</title>
<style>:root{color-scheme:light dark;--bg:#f5f7fa;--panel:#fff;--text:#171a20;--muted:#626b78;--border:#dce1e8}*{box-sizing:border-box}[hidden]{display:none!important}body{margin:0;background:var(--bg);color:var(--text);font:14px/1.6 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;display:grid;min-height:100vh;place-items:center}main{width:min(440px,calc(100vw - 48px));padding:32px;background:var(--panel);border:1px solid var(--border);border-radius:16px}header{display:flex;align-items:center;gap:10px;font-size:22px;font-weight:600;margin-bottom:24px}header svg{width:24px;height:24px;flex:none}h1{font-size:22px;margin:0 0 8px}p{color:var(--muted);margin:0 0 20px}a,button{display:block;width:100%;text-align:center;border-radius:8px;padding:10px 16px;font:inherit;text-decoration:none;border:1px solid var(--border);background:var(--panel);color:var(--text);cursor:pointer}button{background:#2463eb;color:white;border-color:#2463eb;margin-top:12px}form{margin-top:24px;padding-top:24px;border-top:1px solid var(--border)}label{display:block;margin-bottom:8px}input{width:100%;padding:10px 12px;border:1px solid var(--border);border-radius:8px;background:var(--panel);color:var(--text);font:inherit}a:focus-visible,button:focus-visible,input:focus-visible{outline:3px solid #80aaff;outline-offset:2px}@media(prefers-color-scheme:dark){:root{--bg:#121212;--panel:#202020;--text:#e7e7e7;--muted:#a5a5a5;--border:#414141}}</style>
<main><header>${BRAND_MARK} 警务助手</header><h1>选择使用方式</h1><p>官方 DSH 在本机运行。个人与企业使用独立空间。</p><a href="workdsh://personal">个人使用</a><form action="workdsh://enterprise" method="get">${managed ? `<label>企业后台</label><p>${escaped}</p>` : `<label for="portal">企业后台地址</label><input id="portal" name="portal" type="url" required placeholder="https://企业地址" value="${escaped}" autocomplete="url">`}${enterpriseAvailable ? `<button type="submit">企业登录</button>` : `<button type="button" disabled>请先安装企业账号插件</button><p>进入个人空间，在插件管理中安装企业插件，再从工作区菜单切换到企业登录。</p>`}</form></main></html>`
}

export function enterpriseLoginHtml(backend: string): string {
  const base = connectionEntryHtml(backend)
  const start = base.indexOf('<main>')
  const escaped = backend.replace(/[&<>"']/g, value => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[value]!)
  return base.slice(0, start).replace('form-action workdsh:', "form-action 'none'") + `<main><header>${BRAND_MARK} 警务助手</header><h1>登录企业 Desktop</h1><p>${escaped}</p><form id="enterprise-login"><label for="account">账号</label><input id="account" autocomplete="username" required maxlength="254"><label for="password" style="margin-top:16px">密码</label><input id="password" type="password" autocomplete="current-password" required maxlength="512"><button type="submit">登录并在本机运行</button></form><p id="status" role="status" style="margin-top:16px"></p><a href="workdsh://entry" style="margin-top:16px">返回使用方式</a></main></html>`
}

/** Trusted carrier loading surface; no remote content or credentials are embedded. */
export function connectionLoadingHtml(message: string): string {
  const base = connectionEntryHtml('')
  const escaped = message.replace(/[&<>"']/g, value => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[value]!)
  return base.slice(0, base.indexOf('<main>')) + `<style>main{animation:appear .16s ease-out}.spinner{width:28px;height:28px;border:3px solid var(--border);border-top-color:#2463eb;border-radius:50%;animation:spin .8s linear infinite;margin:24px auto}@keyframes spin{to{transform:rotate(360deg)}}@keyframes appear{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}@media(prefers-reduced-motion:reduce){main,.spinner{animation:none}}</style><main aria-busy="true"><header>${BRAND_MARK} 警务助手</header><h1 role="status">${escaped}</h1><p>正在准备工作区并启动本机 DSH，请稍候。运行环境和内置插件已随安装包提供。</p><div class="spinner" aria-hidden="true"></div></main></html>`
}

const escapeHtml = (value: string): string => value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

/**
 * Account splash (参考 WorkBuddy 初始化准备页面): light surface, the whole block centred
 * both ways — logo, title, subtitle and an indeterminate green progress bar.
 * PNG logo is inlined as a base64 data URI by the main process; the page never
 * loads remote resources (CSP keeps `default-src 'none'`).
 */
export function accountSplashHtml(logo: string | undefined, copy: { title: string, subtitle: string }): string {
  const mark = logo !== undefined ? `<img src="${logo}" alt="logo" class="logo">` : BRAND_MARK
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>警务助手</title>
<style>:root{color-scheme:light;--text:#111827;--muted:#4b5563;--faint:#6b7280;--track:#dbe7fd;--accent:#2463eb}*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#fff;color:var(--text);font:14px/1.6 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif}main{display:flex;flex-direction:column;align-items:center;text-align:center;padding:24px}.logo{width:clamp(180px,calc(100vh - 270px),400px);height:auto;object-fit:contain;margin:0 0 26px}.title{font-size:40px;font-weight:700;letter-spacing:1px;margin:0 0 14px}.subtitle{font-size:16px;color:var(--muted);margin:0 0 34px}.bar{position:relative;width:min(560px,72vw);height:6px;border-radius:3px;background:var(--track);overflow:hidden}.bar-fill{position:absolute;top:0;bottom:0;left:0;width:30%;border-radius:3px;background:var(--accent);animation:sweep 1.4s ease-in-out infinite;will-change:transform}@keyframes sweep{0%{transform:translateX(-100%)}100%{transform:translateX(334%)}}</style>
<main id="splash">${mark}<h1 class="title">${escapeHtml(copy.title)}</h1><p class="subtitle">${escapeHtml(copy.subtitle)}</p><div class="bar" id="splash-bar"><i class="bar-fill"></i></div></main></html>`
}

/**
 * Account login page: light surface, centred logo (原比例不变), 一行标题、两枚带图标输入框
 * 与渐变主按钮。登录中/失败的反馈全部由 #status 的 class 驱动（preload 只写 className 与
 * textContent），因此页面内不含任何脚本；密码显隐由 connection-preload 绑定。
 * Credentials are submitted to the main process over IPC; the backend address is not rendered.
 */
export function accountLoginHtml(logo: string | undefined, title: string): string {
  const mark = logo !== undefined ? `<img src="${logo}" alt="logo" class="logo">` : BRAND_MARK
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>登录 · ${escapeHtml(title)}</title>
<style>:root{color-scheme:light;--ink:#0b1220;--ink-2:#3b4658;--muted:#8b93a7;--line:#e6e9f0;--field:#f7f9fc;--accent:#2563eb;--accent-2:#0ea5e9;--accent-deep:#1e3a8a;--ring:rgba(37,99,235,.14);--ease:cubic-bezier(.22,.61,.36,1)}*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;grid-template-rows:1fr auto;background:#fff;color:var(--ink);font:14px/1.6 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;-webkit-font-smoothing:antialiased}main{display:flex;flex-direction:column;align-items:center;justify-content:center;padding:26px 24px 6px}
.hero{position:relative;display:grid;place-items:center}.hero::after{content:"";position:absolute;inset:-16% -20%;z-index:0;pointer-events:none;background:radial-gradient(50% 52% at 50% 56%,rgba(56,132,255,.17),rgba(56,132,255,0) 70%);filter:blur(4px);animation:breathe 7s ease-in-out infinite}
.logo{position:relative;z-index:1;width:clamp(180px,calc(100vh - 450px),400px);height:auto;object-fit:contain;filter:drop-shadow(0 16px 24px rgba(28,63,136,.16));animation:float 6.5s ease-in-out infinite}
@keyframes float{50%{transform:translateY(-7px)}}@keyframes breathe{50%{opacity:.6;transform:scale(1.05)}}
.title{margin:16px 0 24px;text-align:center;font-size:clamp(20px,2.4vw,24px);font-weight:700;letter-spacing:.3px;color:var(--ink)}
form{display:flex;flex-direction:column;width:min(352px,100%);gap:12px}
.field{position:relative;display:flex;align-items:center;gap:10px;height:48px;padding:0 14px;border:1px solid var(--line);border-radius:14px;background:var(--field);transition:border-color .18s var(--ease),background .18s var(--ease),box-shadow .18s var(--ease)}
.field:hover{background:#f3f6fc}.field:focus-within{background:#fff;border-color:var(--accent);box-shadow:0 0 0 4px var(--ring),0 10px 22px -16px rgba(37,99,235,.55)}
.field.invalid{border-color:#eaa79f;background:#fffafa;box-shadow:0 0 0 3px rgba(217,45,32,.07);animation:shake .42s var(--ease)}
.field.invalid .ico{color:#d0736a}.field.invalid input::placeholder{color:#cf5a45}
.field .ico{width:18px;height:18px;flex:none;color:#9aa3b5;transition:color .18s var(--ease),transform .18s var(--ease)}.field:focus-within .ico{color:var(--accent);transform:scale(1.04)}
.field.invalid:focus-within .ico{color:#d0736a}.field.invalid:focus-within{border-color:#eaa79f;background:#fffafa;box-shadow:0 0 0 3px rgba(217,45,32,.07)}
.field input{flex:1;min-width:0;height:100%;border:0;outline:none;background:none;font:inherit;color:var(--ink)}.field input::placeholder{color:#a9b0bf}
.eye{display:grid;place-items:center;width:26px;height:26px;flex:none;padding:0;border:0;border-radius:8px;background:none;color:#9aa3b5;cursor:pointer;transition:color .16s,background .16s}.eye:hover{color:var(--ink-2);background:#eef1f7}.eye:focus-visible{outline:none;box-shadow:0 0 0 3px var(--ring)}.eye svg{width:17px;height:17px}
.submit-wrap{position:relative}
.submit{position:relative;display:block;width:100%;height:48px;margin-top:0;padding:0;overflow:hidden;cursor:pointer;border:0;border-radius:14px;color:#fff;font:inherit;font-weight:600;letter-spacing:.08em;background:linear-gradient(135deg,var(--accent-deep),var(--accent) 52%,var(--accent-2));background-size:170% 100%;box-shadow:0 10px 22px -12px rgba(30,58,138,.65),inset 0 1px 0 rgba(255,255,255,.18);transition:background-position .45s var(--ease),box-shadow .22s var(--ease),transform .14s var(--ease)}
.submit:hover{background-position:100% 0;box-shadow:0 15px 30px -14px rgba(30,58,138,.72),inset 0 1px 0 rgba(255,255,255,.24)}.submit:active{transform:translateY(1px) scale(.996)}.submit:focus-visible{outline:none;box-shadow:0 0 0 4px var(--ring),0 15px 30px -14px rgba(30,58,138,.72)}.submit:disabled{cursor:default}
.submit .label{display:inline-flex;align-items:center;justify-content:center;gap:8px;transition:opacity .18s,visibility .18s}.submit .label svg{width:16px;height:16px;transition:transform .22s var(--ease)}.submit:hover .label svg{transform:translateX(3px)}
.spinner{position:absolute;inset:0;display:none;align-items:center;justify-content:center;gap:9px;letter-spacing:.04em;font-weight:600}.spinner .ring{width:15px;height:15px;border-radius:50%;border:2px solid rgba(255,255,255,.32);border-top-color:#fff;animation:spin .7s linear infinite}
@keyframes spin{to{transform:rotate(360deg)}}
form:has(#status.pending) .submit .label{opacity:0;visibility:hidden}form:has(#status.pending) .submit .spinner{display:flex}
form:has(#status.pending) .field{opacity:.7}form:has(#status.pending) .eye{opacity:.5;pointer-events:none}
.progress{position:absolute;left:0;right:0;top:100%;margin-top:4px;height:2px;border-radius:2px;overflow:hidden;opacity:0;transition:opacity .2s}.progress b{display:block;height:100%;width:36%;border-radius:2px;transform:translateX(-100%);background:linear-gradient(90deg,transparent,#60a5fa,#22d3ee,transparent)}
form:has(#status.pending) .progress{opacity:1}form:has(#status.pending) .progress b{animation:slide 1.15s ease-in-out infinite}
@keyframes slide{to{transform:translateX(280%)}}
#status{margin:0;display:none}#status.show{display:flex;align-items:flex-start;gap:8px;padding:10px 12px;border:1px solid transparent;border-radius:12px;font-size:13px;line-height:1.5;font-weight:500;animation:pop .26s var(--ease) both}
#status.show::before{content:"";flex:none;width:16px;height:16px;margin-top:2px;background:currentColor;-webkit-mask:var(--ico) center/contain no-repeat;mask:var(--ico) center/contain no-repeat}
#status.pending{display:none}
#status.ok{--ico:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='%23000'%3E%3Cpath d='M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm-1.3 14.2-4-4 1.4-1.4 2.6 2.6 5.2-5.2 1.4 1.4-6.6 6.6z'/%3E%3C/svg%3E");color:#0b7a4b;background:#ecfdf5;border-color:#c9efdd}
#status.error{--ico:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='%23000'%3E%3Cpath d='M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 15h-2v-2h2v2zm0-4h-2V7h2v6z'/%3E%3C/svg%3E");color:#b42318;background:#fef3f2;border-color:#fbe0dd;animation:pop .26s var(--ease) both,shake .46s .02s var(--ease)}
@keyframes pop{from{opacity:0;transform:translateY(-5px) scale(.99)}}@keyframes shake{10%,90%{transform:translateX(-1.5px)}30%,70%{transform:translateX(3px)}50%{transform:translateX(-3px)}}
footer{padding:0 0 18px;text-align:center;font-size:13px;color:var(--muted)}
@media(prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}@media(prefers-color-scheme:dark){:root{color-scheme:light}}</style>
<main class="login">
<div class="hero">${mark}</div>
<h1 class="title">${escapeHtml(title)}</h1>
<form id="account-login" autocomplete="on" novalidate>
<label class="field"><svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><circle cx="12" cy="8.2" r="3.6"/><path d="M4.8 20c1.5-3.6 4-5.4 7.2-5.4s5.7 1.8 7.2 5.4"/></svg><input id="account" placeholder="请输入账号" aria-label="账号" autocomplete="username" required maxlength="254" spellcheck="false"></label>
<label class="field"><svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><rect x="4.6" y="10.2" width="14.8" height="10" rx="3"/><path d="M8.2 10.2V7.8a3.8 3.8 0 0 1 7.6 0v2.4"/></svg><input id="password" type="password" placeholder="请输入密码" aria-label="密码" autocomplete="current-password" required maxlength="512"><button type="button" class="eye" id="password-eye" aria-label="显示密码" aria-pressed="false"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M2.6 12S6 5.6 12 5.6 21.4 12 21.4 12S18 18.4 12 18.4 2.6 12 2.6 12z"/><circle cx="12" cy="12" r="2.9"/></svg></button></label>
<div class="submit-wrap"><button type="submit" id="login-button" class="submit"><span class="label">登录<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h13"/><path d="M12.5 5.5 19 12l-6.5 6.5"/></svg></span><span class="spinner"><i class="ring"></i>正在登录…</span></button><i class="progress"><b></b></i></div>
<p id="status" role="status" aria-live="polite"></p>
</form>
</main><footer></footer></html>`
}
