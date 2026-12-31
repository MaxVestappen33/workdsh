/**
 * 设置左侧栏「账户管理」：
 * 1. 个人信息（姓名、部门、身份证号、联系电话）
 * 2. 修改密码（桌面内表单，经宿主转发后台）
 * 3. 系统授权（警信、邮箱）— 预留
 *
 * 版式对齐「通用设置 / 桌面悬浮球」：页标题 + 分组标题 + 左右行 + 底部分隔线。
 */
import * as React from 'react';
import { useCallback, useEffect, useState } from 'react';
import { Button } from '@deepseek-ai/dsh-client-ui-primitives';

/** 与宿主 `index.ts` 中的 ACCOUNT_PATH 保持一致；客户端不导入宿主入口，避免打进浏览器包。 */
const ACCOUNT_PATH = '/api/workdsh-account';
const REQUEST_TIMEOUT_MS = 30_000;

export interface AccountProfileForm {
  realname: string;
  department: string;
  idCard: string;
  phone: string;
}

const EMPTY_PROFILE: AccountProfileForm = {
  realname: '',
  department: '',
  idCard: '',
  phone: '',
};

type RequestResult<T> =
  | { ok: true; value: T }
  | { ok: false; message: string };

async function accountRequest<T>(endpoint: string, payload?: Record<string, unknown>): Promise<RequestResult<T>> {
  try {
    const response = await fetch(ACCOUNT_PATH, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ endpoint, ...(payload ? { payload } : {}) }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const result = await response.json().catch(() => undefined) as {
      ok?: boolean;
      value?: T;
      error?: { message?: unknown; code?: unknown };
    } | undefined;
    if (!response.ok || result?.ok !== true) {
      const message = typeof result?.error?.message === 'string' && result.error.message.trim()
        ? result.error.message.trim()
        : '请求失败，请重试。';
      return { ok: false, message };
    }
    return { ok: true, value: result.value as T };
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === 'TimeoutError')
      return { ok: false, message: '请求超时，请检查连接后重试。' };
    if (cause instanceof TypeError) return { ok: false, message: '无法连接本机服务，请稍后重试。' };
    return { ok: false, message: cause instanceof Error && cause.message ? cause.message : '请求失败，请重试。' };
  }
}

/** 后台尚未就绪时的常见文案：页面加载时改为轻提示，不打断填写。 */
function isBackendPending(message: string): boolean {
  return /未配置|unavailable|404|Not Found|路径不存在|找不到/iu.test(message);
}

function FieldRow(props: {
  readonly label: string;
  readonly hint?: string;
  readonly value: string;
  readonly type?: string;
  readonly autoComplete?: string;
  readonly placeholder?: string;
  readonly disabled?: boolean;
  readonly onChange?: (value: string) => void;
}): React.ReactElement {
  return (
    <div className="wd-am-row">
      <div className="wd-am-row-text">
        <div className="wd-am-row-title">{props.label}</div>
        {props.hint ? <div className="wd-am-row-desc">{props.hint}</div> : null}
      </div>
      <input
        className="wd-am-input"
        type={props.type ?? 'text'}
        value={props.value}
        autoComplete={props.autoComplete}
        placeholder={props.placeholder}
        disabled={props.disabled || !props.onChange}
        readOnly={!props.onChange}
        onChange={event => props.onChange?.(event.target.value)}
      />
    </div>
  );
}

/** 睁眼 / 闭眼：控制密码明文与掩码切换。 */
function EyeIcon(props: { readonly open: boolean }): React.ReactElement {
  if (props.open) {
    return (
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" stroke="currentColor" strokeWidth="1.6" />
        <circle cx="12" cy="12" r="3" stroke="currentColor" strokeWidth="1.6" />
      </svg>
    );
  }
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M3 3l18 18" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <path d="M10.6 10.7a2.9 2.9 0 0 0 4 4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <path
        d="M9.9 5.2A11.4 11.4 0 0 1 12 5c6.5 0 10 7 10 7a18.4 18.4 0 0 1-2.3 3.2M6.1 6.2A18.2 18.2 0 0 0 2 12s3.5 7 10 7c1.5 0 2.9-.3 4.1-.8"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

function PasswordFieldRow(props: {
  readonly label: string;
  readonly value: string;
  readonly autoComplete?: string;
  readonly placeholder?: string;
  readonly disabled?: boolean;
  readonly onChange: (value: string) => void;
}): React.ReactElement {
  const [visible, setVisible] = useState(false);
  return (
    <div className="wd-am-row">
      <div className="wd-am-row-text">
        <div className="wd-am-row-title">{props.label}</div>
      </div>
      <div className="wd-am-password">
        <input
          className="wd-am-input wd-am-input-password"
          type={visible ? 'text' : 'password'}
          value={props.value}
          autoComplete={props.autoComplete}
          placeholder={props.placeholder}
          disabled={props.disabled}
          onChange={event => props.onChange(event.target.value)}
        />
        <button
          type="button"
          className="wd-am-eye"
          disabled={props.disabled}
          aria-label={visible ? '隐藏密码' : '显示密码'}
          aria-pressed={visible}
          onClick={() => setVisible(prev => !prev)}
        >
          <EyeIcon open={visible} />
        </button>
      </div>
    </div>
  );
}

function StatusLine(props: { readonly tone: 'ok' | 'fail' | 'info'; readonly children: React.ReactNode }): React.ReactElement {
  return <p className={`wd-am-status ${props.tone}`} role="status">{props.children}</p>;
}

/** 设置页内容。 */
export function AccountManagementSection(): React.ReactElement {
  const [profile, setProfile] = useState<AccountProfileForm>(EMPTY_PROFILE);
  const [profileLoading, setProfileLoading] = useState(true);
  const [profileBusy, setProfileBusy] = useState(false);
  const [profileMessage, setProfileMessage] = useState<{ tone: 'ok' | 'fail' | 'info'; text: string }>();

  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordMessage, setPasswordMessage] = useState<{ tone: 'ok' | 'fail' | 'info'; text: string }>();

  const loadProfile = useCallback(async (): Promise<void> => {
    setProfileLoading(true);
    setProfileMessage(undefined);
    const result = await accountRequest<AccountProfileForm>('profile-get');
    if (result.ok) {
      setProfile({
        realname: result.value?.realname ?? '',
        department: result.value?.department ?? '',
        idCard: result.value?.idCard ?? '',
        phone: result.value?.phone ?? '',
      });
    } else {
      try {
        const me = await fetch('/api/auth/me', {
          credentials: 'same-origin',
          signal: AbortSignal.timeout(8_000),
        });
        if (me.ok) {
          const value = await me.json() as {
            displayName?: unknown;
            organizationName?: unknown;
            phone?: unknown;
          };
          setProfile({
            realname: typeof value.displayName === 'string' ? value.displayName : '',
            department: typeof value.organizationName === 'string' ? value.organizationName : '',
            idCard: '',
            phone: typeof value.phone === 'string' ? value.phone : '',
          });
          if (isBackendPending(result.message)) {
            setProfileMessage({ tone: 'info', text: '当前显示登录快照；后台资料接口就绪后可保存。' });
          } else {
            setProfileMessage({ tone: 'fail', text: result.message });
          }
        } else if (isBackendPending(result.message)) {
          setProfileMessage({ tone: 'info', text: '后台资料接口尚未就绪，可先查看与编辑本地表单。' });
        } else {
          setProfileMessage({ tone: 'fail', text: result.message });
        }
      } catch {
        if (isBackendPending(result.message)) {
          setProfileMessage({ tone: 'info', text: '后台资料接口尚未就绪，可先查看与编辑本地表单。' });
        } else {
          setProfileMessage({ tone: 'fail', text: result.message });
        }
      }
    }
    setProfileLoading(false);
  }, []);

  useEffect(() => { void loadProfile(); }, [loadProfile]);

  const saveProfile = async (): Promise<void> => {
    if (profileBusy) return;
    setProfileBusy(true);
    setProfileMessage(undefined);
    const result = await accountRequest<AccountProfileForm>('profile-save', { ...profile });
    if (result.ok) {
      setProfile({
        realname: result.value?.realname ?? profile.realname,
        department: result.value?.department ?? profile.department,
        idCard: result.value?.idCard ?? profile.idCard,
        phone: result.value?.phone ?? profile.phone,
      });
      setProfileMessage({ tone: 'ok', text: '个人信息已保存。' });
    } else {
      setProfileMessage({
        tone: isBackendPending(result.message) ? 'info' : 'fail',
        text: isBackendPending(result.message) ? '后台资料保存接口尚未就绪，请稍后再试。' : result.message,
      });
    }
    setProfileBusy(false);
  };

  const changePassword = async (): Promise<void> => {
    if (passwordBusy) return;
    setPasswordBusy(true);
    setPasswordMessage(undefined);
    if (!oldPassword) {
      setPasswordMessage({ tone: 'fail', text: '请输入当前密码。' });
      setPasswordBusy(false);
      return;
    }
    if (newPassword.length < 6) {
      setPasswordMessage({ tone: 'fail', text: '新密码至少 6 位。' });
      setPasswordBusy(false);
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordMessage({ tone: 'fail', text: '两次输入的新密码不一致。' });
      setPasswordBusy(false);
      return;
    }
    const result = await accountRequest<{ changed?: boolean }>('change-password', {
      oldPassword, newPassword, confirmPassword,
    });
    if (result.ok) {
      setOldPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPasswordMessage({ tone: 'ok', text: '密码已修改。' });
    } else {
      setPasswordMessage({
        tone: isBackendPending(result.message) ? 'info' : 'fail',
        text: isBackendPending(result.message)
          ? '后台改密接口尚未就绪，请稍后再试。'
          : result.message,
      });
    }
    setPasswordBusy(false);
  };

  const formBusy = profileLoading || profileBusy;

  return (
    <section className="wd-am" data-testid="workdsh-account-management">
      <style>{ACCOUNT_MGMT_CSS}</style>
      <h1 className="wd-am-title">账户管理</h1>

      <div className="wd-am-group-title">个人信息</div>
      <div className="wd-am-card">
        <FieldRow
          label="姓名"
          value={profile.realname}
          disabled={formBusy}
          onChange={value => setProfile(prev => ({ ...prev, realname: value }))}
        />
        <FieldRow
          label="部门"
          hint="来自组织架构，不可在此修改"
          value={profile.department}
          disabled
        />
        <FieldRow
          label="身份证号"
          value={profile.idCard}
          disabled={formBusy}
          onChange={value => setProfile(prev => ({ ...prev, idCard: value }))}
        />
        <FieldRow
          label="联系电话"
          value={profile.phone}
          disabled={formBusy}
          onChange={value => setProfile(prev => ({ ...prev, phone: value }))}
        />
        {profileMessage && <StatusLine tone={profileMessage.tone}>{profileMessage.text}</StatusLine>}
        <div className="wd-am-actions">
          <Button variant="outline" size="sm" disabled={formBusy} onClick={() => void loadProfile()}>
            重新加载
          </Button>
          <Button variant="primary" size="sm" disabled={formBusy} onClick={() => void saveProfile()}>
            {profileBusy ? '保存中…' : '保存'}
          </Button>
        </div>
      </div>

      <div className="wd-am-group-title">修改密码</div>
      <div className="wd-am-card">
        <PasswordFieldRow
          label="当前密码"
          autoComplete="current-password"
          value={oldPassword}
          disabled={passwordBusy}
          onChange={setOldPassword}
        />
        <PasswordFieldRow
          label="新密码"
          autoComplete="new-password"
          placeholder="至少 6 位"
          value={newPassword}
          disabled={passwordBusy}
          onChange={setNewPassword}
        />
        <PasswordFieldRow
          label="确认新密码"
          autoComplete="new-password"
          value={confirmPassword}
          disabled={passwordBusy}
          onChange={setConfirmPassword}
        />
        {passwordMessage && <StatusLine tone={passwordMessage.tone}>{passwordMessage.text}</StatusLine>}
        <div className="wd-am-actions">
          <Button variant="primary" size="sm" disabled={passwordBusy} onClick={() => void changePassword()}>
            {passwordBusy ? '提交中…' : '保存密码'}
          </Button>
        </div>
      </div>

      <div className="wd-am-group-title">系统授权</div>
      <div className="wd-am-card">
        <div className="wd-am-row wd-am-row-static">
          <div className="wd-am-row-text">
            <div className="wd-am-row-title">警信 / 邮箱</div>
            <div className="wd-am-row-desc">已预留入口，后续接入后台后再开放编辑与保存。</div>
          </div>
          <span className="wd-am-badge">即将支持</span>
        </div>
      </div>
    </section>
  );
}

const ACCOUNT_MGMT_CSS = `
.wd-am {
  display: flex;
  flex-direction: column;
  padding: 4px 0 32px;
  color: var(--dsw-alias-label-primary);
  max-width: 720px;
  background: transparent;
}
.wd-am-title {
  margin: 0 0 8px;
  font-size: 18px;
  font-weight: 600;
  line-height: 26px;
}
.wd-am-group-title {
  margin: 18px 0 8px;
  font-size: 13px;
  font-weight: 600;
  line-height: 20px;
  color: var(--dsw-alias-label-primary);
}
.wd-am-group-title:first-of-type { margin-top: 8px; }
.wd-am-card {
  display: flex;
  flex-direction: column;
  min-width: 0;
  overflow: hidden;
  padding: 4px 16px 8px;
  border: 0.5px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l2));
  border-radius: var(--dsw-radius-xl);
  background: var(--dsw-alias-settings-card-fill, #ffffff);
}
.wd-am-card > .wd-am-row:last-of-type { border-bottom: 0; }
.wd-am-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  min-width: 0;
  padding: 14px 0;
  border-bottom: 0.5px solid var(--dsw-alias-border-l2);
}
.wd-am-row-static { align-items: flex-start; border-bottom: 0; }
.wd-am-row-text { min-width: 0; flex: 1 1 auto; }
.wd-am-row-title {
  font-size: 14px;
  line-height: 20px;
  color: var(--dsw-alias-label-primary);
}
.wd-am-row-desc {
  margin-top: 4px;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
}
.wd-am-input,
.wd-am-password {
  box-sizing: border-box;
  flex: 0 1 220px;
  width: 220px;
  max-width: min(220px, 48%);
  min-width: 0;
}
.wd-am-input {
  height: 32px;
  padding: 0 12px;
  border-radius: 9px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-l2, #ffffff);
  color: inherit;
  font: inherit;
  font-size: 13px;
}
.wd-am-password {
  position: relative;
}
.wd-am-input-password {
  flex: none;
  width: 100%;
  max-width: none;
  padding-right: 36px;
}
.wd-am-eye {
  position: absolute;
  top: 50%;
  right: 4px;
  transform: translateY(-50%);
  display: inline-grid;
  place-items: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  cursor: pointer;
}
.wd-am-eye:hover:not(:disabled) { color: var(--dsw-alias-label-primary); background: color-mix(in srgb, currentColor 6%, transparent); }
.wd-am-eye:disabled { opacity: 0.55; cursor: default; }
.wd-am-input:focus {
  outline: none;
  border-color: color-mix(in srgb, #2f6bff 55%, transparent);
  box-shadow: 0 0 0 3px color-mix(in srgb, #2f6bff 16%, transparent);
}
.wd-am-input:disabled,
.wd-am-input:read-only {
  opacity: 0.72;
  cursor: default;
}
.wd-am-badge {
  flex: 0 0 auto;
  margin-top: 2px;
  padding: 2px 8px;
  border-radius: 999px;
  border: 1px solid var(--dsw-alias-border-l2);
  font-size: 11px;
  line-height: 16px;
  color: var(--dsw-alias-label-tertiary);
  background: transparent;
}
.wd-am-actions {
  display: flex;
  gap: 8px;
  justify-content: flex-end;
  padding: 12px 0 4px;
}
.wd-am-status { margin: 8px 0 0; font-size: 12px; line-height: 18px; }
.wd-am-status.ok { color: #14663e; }
.wd-am-status.fail { color: var(--dsw-alias-state-error-primary, #d92d20); }
.wd-am-status.info { color: var(--dsw-alias-label-secondary); }
@media (max-width: 560px) {
  .wd-am-row { flex-direction: column; align-items: stretch; gap: 8px; }
  .wd-am-input,
  .wd-am-password { flex: 1 1 auto; width: 100%; max-width: none; }
}
`;
