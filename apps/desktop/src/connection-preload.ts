/** Only the carrier's own login documents receive this preload. No member token API. */
import { ipcRenderer } from 'electron'

window.addEventListener('DOMContentLoaded', () => {
  const status = document.querySelector<HTMLElement>('#status')
  /**
   * 统一渲染状态提示：pending 灰、ok 绿、error 红；空文本时由 CSS 自动隐藏。
   * 文案只是提示，不承担真实进度；避免出现与实际阶段不符的措辞。
   */
  const show = (kind: 'pending' | 'ok' | 'error', text: string): void => {
    if (!status) return
    status.className = `show ${kind}`
    status.textContent = text
  }
  const accountForm = document.querySelector<HTMLFormElement>('#account-login')
  const enterpriseForm = document.querySelector<HTMLFormElement>('#enterprise-login')
  if (accountForm && status) {
    let busy = false
    const perform = async (value: { username: string, password: string }): Promise<void> => {
      if (busy) return
      busy = true; show('pending', '正在登录…')
      const button = accountForm.querySelector<HTMLButtonElement>('button[type="submit"]')
      if (button) button.disabled = true
      let admitted = false
      try {
        const result = await ipcRenderer.invoke('workdsh:account-login', value) as { error?: string, ok?: boolean }
        if (result.error) show('error', result.error)
        else if (result.ok) { show('ok', '登录成功'); admitted = true }
        else show('pending', '登录中…')
      } catch { show('error', '无法完成登录，请稍后重试') }
      finally {
        busy = false
        // 登录成功后保持按钮禁用：窗口即将切换为主界面，不需要再次提交。
        if (button && !admitted && !accountForm.dataset.shutdown) button.disabled = false
      }
    }
    /**
     * 必填校验：页面已声明 novalidate，避免 Chromium 原生气泡（样式不可控、且会盖住登录按钮）。
     * 这里直接标记空字段：红框 + 抖动 + 聚焦，占位文案同时转红，足够说明缺哪一项。
     */
    const clearInvalid = (input: HTMLInputElement): void => {
      input.closest<HTMLElement>('.field')?.classList.remove('invalid')
      input.removeAttribute('aria-invalid')
    }
    const flagInvalid = (input: HTMLInputElement): void => {
      const field = input.closest<HTMLElement>('.field')
      if (!field) return
      // 先移除再添加，重放抖动动画（同一元素连续提交两次也要有反馈）。
      field.classList.remove('invalid')
      void field.offsetWidth
      field.classList.add('invalid')
      input.setAttribute('aria-invalid', 'true')
    }
    accountForm.addEventListener('submit', event => {
      event.preventDefault()
      const account = document.querySelector<HTMLInputElement>('#account')!
      const password = document.querySelector<HTMLInputElement>('#password')!
      const missing = [account, password].filter(input => input.value.trim() === '')
      if (missing.length > 0) {
        status.className = ''
        status.textContent = ''
        for (const input of missing) flagInvalid(input)
        missing[0]!.focus()
        return
      }
      // 保留输入值：登录失败时用户可直接重试，不必重新输入密码。
      const value = { username: account.value, password: password.value }
      void perform(value)
    })
    for (const input of [document.querySelector<HTMLInputElement>('#account'), document.querySelector<HTMLInputElement>('#password')]) {
      input?.addEventListener('input', () => clearInvalid(input))
    }
    // 登录成功后主进程要在切过场页前给出提示：invoke 返回时页面已被替换，因此走主动推送。
    ipcRenderer.on('workdsh:account-login-state', (_event, state: unknown) => {
      const value = state as { kind?: unknown, text?: unknown } | undefined
      if ((value?.kind === 'ok' || value?.kind === 'error') && typeof value.text === 'string') show(value.kind, value.text)
    })
    // 密码显隐：登录页受 CSP 限制不能内联脚本，交互放在可信 preload 里。
    const passwordField = document.querySelector<HTMLInputElement>('#password')
    const passwordEye = document.querySelector<HTMLButtonElement>('#password-eye')
    passwordEye?.addEventListener('click', () => {
      if (!passwordField) return
      const hidden = passwordField.type === 'password'
      passwordField.type = hidden ? 'text' : 'password'
      passwordEye.setAttribute('aria-label', hidden ? '隐藏密码' : '显示密码')
      passwordEye.setAttribute('aria-pressed', String(hidden))
      passwordField.focus()
    })
  }
  if (enterpriseForm && status) {
    let busy = false
    const perform = async (value: { account: string, password: string }): Promise<void> => {
      if (busy) return
      busy = true; show('pending', '正在核验企业账号并准备本机运行…')
      for (const button of enterpriseForm.querySelectorAll('button')) button.disabled = true
      try {
        const result = await ipcRenderer.invoke('workdsh:enterprise-login', value) as { error?: string }
        if (result.error) show('error', result.error)
        else show('ok', '认证成功')
      } catch { show('error', '无法完成操作，请返回入口后重试') }
      finally {
        busy = false
        for (const button of enterpriseForm.querySelectorAll('button')) button.disabled = false
      }
    }
    enterpriseForm.addEventListener('submit', event => {
      event.preventDefault()
      const account = document.querySelector<HTMLInputElement>('#account')!
      const password = document.querySelector<HTMLInputElement>('#password')!
      // 保留输入值：登录失败时用户可直接重试，不必重新输入密码。
      const value = { account: account.value, password: password.value }
      void perform(value)
    })
  }
})
