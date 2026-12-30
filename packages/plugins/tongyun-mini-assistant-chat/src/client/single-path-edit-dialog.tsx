/**
 * 单路径「编辑工作区」弹窗：遮蔽官方 shell.overlay 的 workspace.edit-project 座位。
 *
 * 与登录后的地址设置弹窗一致：工作区名称可编辑、目录只保留一个主目录，
 * 通过系统原生目录选择器调整（不提供可编辑路径输入框、不显示「添加文件夹」）。
 * 保存沿用官方 saveProject（rename + updateEnvironment）：
 * - 名称变化写入 workspace.title；
 * - 目录变化以单元素 resources 覆盖该工作区 environment，Host 内存与 workspace.json 同步更新，
 *   并经由 Host workingDirectory.set 把该工作区下全部既有会话的工作目录一并迁到新路径；
 * - 桌面端 client-workspace-sync 监听 workspace.json，把新名称/新路径同步到工作区行与它的全部会话行。
 */
import { useCallback, useEffect, useState, type JSX, type KeyboardEvent } from 'react';
import {
  Button, IconFolderCloseRegular, IconWarningTriangleOutlineRegular, Modal,
} from '@deepseek-ai/dsh-client-ui-primitives/client';
import type { EnvironmentView, WorkspaceSnapshot, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client';
import { workspaceDisplayTitle } from '@deepseek-ai/dsh-api-workspace-controller/default-workspace';
import type { SnapshotSelectorHook } from '@deepseek-ai/dsh-client-ui-slots/client';

const ROOT = /^(?:[/\\]|[A-Za-z]:[/\\])$/;
const DEFAULT_NAME_KEY = 'workspace.defaultName';

interface SinglePathEditProps {
  readonly useEditProjectRequest: SnapshotSelectorHook<string | null>;
  readonly useWorkspaces: SnapshotSelectorHook<WorkspaceSnapshot>;
  readonly useEnvironments: SnapshotSelectorHook<readonly EnvironmentView[]>;
  readonly useHostInfo: SnapshotSelectorHook<{ readonly home?: string }>;
  readonly useUnavailableDirectories: SnapshotSelectorHook<ReadonlySet<string>>;
  readonly saveProject: (
    project: Pick<WorkspaceView, 'workspaceId' | 'defaultEnvironmentId'>,
    change: { readonly title?: string, readonly resources?: readonly { readonly kind: 'dir', readonly path: string }[] },
  ) => Promise<void>;
  readonly settleEditProject: () => void;
  readonly checkFolders: (resources: readonly { readonly kind: 'dir', readonly path: string }[]) => void;
  readonly t: (key: string, params?: Record<string, unknown>) => string;
}

interface DirectoryPickerBridge {
  pickWorkspaceDirectory?: (current: string) => Promise<string | undefined>;
}

function picker(): DirectoryPickerBridge | undefined {
  const win = window as unknown as { workdshShell?: DirectoryPickerBridge };
  return win.workdshShell;
}

/**
 * 工作区路径变更后，把其下既有会话的工作目录一起迁移到新路径。
 * 通过官方 Host 的 workingDirectory.set 记录 workspace-root/change，侧栏会话路径随之更新。
 */
export async function syncWorkspaceSessionDirectories(
  entries: readonly { readonly sessionId: string, readonly cwd: string }[],
): Promise<void> {
  if (entries.length === 0) return;
  const response = await fetch('/api/workdsh-projects', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ endpoint: 'sync-session-directories', payload: { entries } }),
    signal: AbortSignal.timeout(20_000),
  });
  const result = await response.json().catch(() => ({})) as {
    ok?: boolean,
    value?: { failed?: readonly { readonly sessionId: string, readonly message: string }[] },
    error?: { message?: string },
  };
  if (!response.ok || !result.ok) {
    throw new Error(result.error?.message ?? `会话路径同步失败（${response.status}）`);
  }
  const failed = result.value?.failed ?? [];
  if (failed.length > 0) {
    throw new Error(`部分会话路径同步失败：${failed.map(item => `${item.sessionId}: ${item.message}`).join('；')}`);
  }
}

let sessionRefresher: (() => Promise<void>) | undefined;
export function setSessionRefresher(refresher: (() => Promise<void>) | undefined): void {
  sessionRefresher = refresher;
}

/** 与官方 EditProjectDialog 一致的「名称 · 上级目录」拆法。 */
function folderParts(path: string, home: string | undefined): { name: string, parent: string } {
  const normalized = home !== undefined && path.startsWith(home) ? `~${path.slice(home.length)}` : path;
  const slash = Math.max(normalized.lastIndexOf('/'), normalized.lastIndexOf('\\'));
  if (slash < 0) return { name: normalized, parent: '' };
  const name = normalized.slice(slash + 1);
  const directory = normalized.slice(0, slash + 1);
  return { name, parent: ROOT.test(directory) ? directory : directory.replace(/[/\\]+$/, '') };
}

export function SinglePathEditProjectDialog(props: SinglePathEditProps): JSX.Element | null {
  const workspaceId = props.useEditProjectRequest(value => value);
  const project = props.useWorkspaces(snapshot => snapshot.items.find(item => item.workspaceId === workspaceId));
  if (project === undefined) return null;
  return <SinglePathForm key={project.workspaceId} {...props} project={project} />;
}

interface FormProps extends SinglePathEditProps {
  readonly project: WorkspaceView;
}

function SinglePathForm({
  project, useEnvironments, useHostInfo, useUnavailableDirectories, saveProject, settleEditProject, checkFolders, t,
}: FormProps): JSX.Element {
  const savedResources = useEnvironments(
    list => list.find(row => row.environmentId === project.defaultEnvironmentId)?.resources,
  );
  const home = useHostInfo(info => info.home);
  const unavailable = useUnavailableDirectories(paths => paths);
  const mainResource = savedResources?.[0];
  const currentPath = mainResource?.path ?? project.path;
  const shownTitle = workspaceDisplayTitle(project.title, t(DEFAULT_NAME_KEY));

  const [editedName, setEditedName] = useState<string | null>(null);
  const [editedPath, setEditedPath] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const draftName = editedName ?? shownTitle;
  const draftPath = editedPath ?? currentPath;
  const trimmed = draftName.trim();
  const titleChanged = trimmed !== project.title && trimmed !== shownTitle;
  const pathChanged = draftPath !== currentPath;
  const { name: folderName, parent: folderParent } = folderParts(draftPath, home);
  const pathUnavailable = unavailable.has(draftPath);
  const blocked = saving || trimmed === '';

  useEffect(() => {
    if (currentPath !== '') checkFolders([{ kind: 'dir', path: currentPath }]);
  }, [checkFolders, currentPath]);

  const close = useCallback((): void => {
    if (!saving) settleEditProject();
  }, [saving, settleEditProject]);

  const pick = useCallback((): void => {
    setError('');
    const api = picker();
    if (api?.pickWorkspaceDirectory === undefined) {
      setError('当前环境不支持目录选择');
      return;
    }
    void api.pickWorkspaceDirectory(draftPath).then(selected => {
      if (selected !== undefined && selected !== '') {
        setEditedPath(selected);
        checkFolders([{ kind: 'dir', path: selected }]);
      }
    }).catch((reason: unknown) => {
      setError(`选择目录失败：${reason instanceof Error ? reason.message : String(reason)}`);
    });
  }, [checkFolders, draftPath]);

  const save = useCallback((): void => {
    if (blocked) return;
    if (!titleChanged && !pathChanged) {
      settleEditProject();
      return;
    }
    setSaving(true);
    setError('');
    // 只写一个目录，去掉此前可能残留的附加目录，保证「只有一个路径」。
    void (async () => {
      try {
        await saveProject(project, {
          ...titleChanged ? { title: trimmed } : {},
          ...pathChanged ? { resources: [{ kind: 'dir', path: draftPath }] } : {},
        });
        if (pathChanged) {
          await syncWorkspaceSessionDirectories(
            project.sessionIds.map(sessionId => ({ sessionId, cwd: draftPath })),
          );
          await sessionRefresher?.();
        }
        settleEditProject();
      } catch (reason: unknown) {
        setSaving(false);
        setError(reason instanceof Error ? reason.message : String(reason));
      }
    })();
  }, [blocked, draftPath, pathChanged, project, saveProject, settleEditProject, titleChanged, trimmed]);

  const saveOnEnter = useCallback((event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    save();
  }, [save]);

  return (
    <Modal
      open
      onClose={close}
      title={t('project.edit.title')}
      closeLabel={t('close')}
      footer={(
        <>
          <Button variant="outline" disabled={saving} onClick={close}>{t('cancel')}</Button>
          <Button variant="primary" disabled={blocked} onClick={save}>{t('save')}</Button>
        </>
      )}
    >
      <div className="wd-single-path-edit">
        <input
          className="wd-single-path-edit-name"
          value={draftName}
          aria-label={t('field.workspaceName')}
          data-modal-autofocus
          disabled={saving}
          onFocus={event => event.target.select()}
          onChange={event => { setEditedName(event.target.value); setError(''); }}
          onKeyDown={saveOnEnter}
        />
        <div className="wd-single-path-edit-label">{t('project.field.folders')}</div>
        <div className="wd-single-path-edit-row" title={draftPath}>
          <span className="wd-single-path-edit-icon" aria-hidden="true">
            {pathUnavailable ? <IconWarningTriangleOutlineRegular size={16} /> : <IconFolderCloseRegular size={16} />}
          </span>
          <span className="wd-single-path-edit-folder">
            <span className="wd-single-path-edit-folder-name">{folderName}</span>
            {folderParent !== '' && <span className="wd-single-path-edit-folder-parent">{folderParent}</span>}
          </span>
          <button
            type="button"
            className="wd-single-path-edit-pick"
            disabled={saving}
            onClick={pick}
          >
            选择…
          </button>
        </div>
        <p className="wd-single-path-edit-hint">{t('project.field.foldersHint')}</p>
        {error !== '' && <div className="wd-single-path-edit-error" role="alert">{error}</div>}
      </div>
      <style>{SINGLE_PATH_EDIT_CSS}</style>
    </Modal>
  );
}

const SINGLE_PATH_EDIT_CSS = `
@layer workdsh-business {
.wd-single-path-edit{display:flex;flex-direction:column;font:13px/20px var(--dsw-font-family);color:var(--dsw-alias-label-primary)}
.wd-single-path-edit-name{box-sizing:border-box;width:100%;height:44px;padding:7px 14px;border:0.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-lg);outline:none;background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:14px;font-weight:400;line-height:22px}
.wd-single-path-edit-name:disabled{color:var(--dsw-alias-label-dimmed)}
.wd-single-path-edit-label{margin:16px 0 6px;color:var(--dsw-alias-label-secondary);font:var(--dsw-font-xxs-12)}
.wd-single-path-edit-row{display:flex;align-items:center;gap:8px;min-height:40px;padding:0 6px 0 14px;border:0.5px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-lg)}
.wd-single-path-edit-icon{flex:none;display:inline-flex;align-items:center;color:var(--dsw-alias-menu-icon)}
.wd-single-path-edit-folder{flex:1 1 0;min-width:0;display:flex;align-items:baseline;white-space:nowrap}
.wd-single-path-edit-folder-name{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis}
.wd-single-path-edit-folder-parent{flex:1 1 0;min-width:0;overflow:hidden;color:var(--dsw-alias-label-tertiary);text-overflow:ellipsis}
.wd-single-path-edit-folder-parent::before{padding:0 4px;content:'·' / ''}
.wd-single-path-edit-pick{flex:none;padding:0 10px;border:0;background:none;color:var(--dsw-alias-label-secondary);font:inherit;font-size:13px;line-height:20px;cursor:pointer}
.wd-single-path-edit-pick:hover{color:var(--dsw-alias-label-primary)}
.wd-single-path-edit-pick:disabled{cursor:default;opacity:.5}
.wd-single-path-edit-hint{margin:8px 0 0;color:var(--dsw-alias-label-tertiary);font:var(--dsw-font-xxs-12)}
.wd-single-path-edit-error{margin-top:8px;color:var(--dsw-alias-state-error-primary);font-size:12px;line-height:18px}
}
`;
