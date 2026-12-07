import type { Context } from '@deepseek-ai/cordis';
import type { PendingApproval } from '@deepseek-ai/dsh-client-ui-approval/client';
import type {} from '@deepseek-ai/dsh-client-locale/client';
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client';
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client';
import { Button, StateDot, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives';
import { useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';

export const name = 'workdsh-approval-client';
export const inject = ['slots', 'locale'];

/** 插件自有文案命名空间，避免与官方 approval 字典冲突。 */
const NS = 'workdsh-approval';

const zh = {
  waiting: '等待审批',
  escalation: '工具 {toolName} 请求越权执行',
  detail: '命令',
  reject: '拒绝',
  allowOnce: '允许一次',
  allowSession: '当前会话全部允许',
  allowSessionHint: '本会话后续审批自动通过，不再弹窗；新建会话或重启客户端后恢复询问。',
};

const en = {
  waiting: 'Waiting for approval',
  escalation: 'Tool {toolName} requested elevated execution',
  detail: 'Command',
  reject: 'Reject',
  allowOnce: 'Allow once',
  allowSession: 'Allow all in this session',
  allowSessionHint: 'Automatically approve later requests in this session without prompting. A new session or client restart restores prompts.',
};

/**
 * 已选择“当前会话全部允许”的会话。只保存在客户端内存中，重启客户端后失效。
 */
const ALLOW_ALL_SESSIONS = new Set<string>();

interface ApprovalPanelProps {
  matched: PendingApproval;
  t: (key: string, params?: Record<string, unknown>) => string;
  resolveReason: (reason: Record<string, string>) => string;
  useChat?: <T>(selector: (snapshot: ChatSnapshotLike) => T) => T | undefined;
}

/** 与官方审批详情一致的最小 Chat 快照结构，只读取关联工具调用的命令参数。 */
interface ToolCallRootLike {
  callId?: string;
  argsRaw?: string;
  phase?: string;
  kind?: unknown;
}

interface ChatSnapshotLike {
  nodes: ReadonlyMap<string, { kind?: string; data?: { root?: ToolCallRootLike } }>;
}

/**
 * 从关联的工具调用参数中提取 shell 命令，行为与官方 ApprovalCommand 一致。
 * @param call - 关联的工具调用根节点。
 * @returns 命令文本；参数缺失或不是命令时返回 undefined。
 */
function commandOf(call: ToolCallRootLike | undefined): string | undefined {
  if (call === undefined || typeof call.argsRaw !== 'string') {
    return undefined;
  }
  try {
    const args = JSON.parse(call.argsRaw) as { command?: unknown };
    return typeof args.command === 'string' ? args.command : undefined;
  } catch {
    return undefined;
  }
}

const rootStyle: CSSProperties = {
  padding: '8px calc(var(--dsh-composer-side-clearance) + 16px) 12px',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
};

const cardStyle: CSSProperties = {
  width: '100%',
  maxWidth: 'var(--dsh-chat-content-width)',
  border: '1px solid var(--dsw-alias-state-warn-secondary)',
  borderRadius: 'var(--dsw-radius-xl, 16px)',
  background: 'var(--dsw-specific-input-major)',
  boxShadow: 'var(--dsw-shadow-lv2)',
  overflow: 'hidden',
};

const stripStyle: CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  padding: '10px 16px',
  background: 'var(--dsw-alias-state-warn-tertiary)',
  color: 'var(--dsw-alias-state-warn-primary)',
  fontSize: 13,
};

const bodyStyle: CSSProperties = {
  boxSizing: 'border-box',
  maxHeight: 'var(--dsh-composer-text-max-height)',
  display: 'flex',
  flexDirection: 'column',
  gap: 6,
  padding: '12px 16px 0',
  overflowY: 'auto',
};

const headlineStyle: CSSProperties = {
  fontSize: 15,
  lineHeight: '24px',
  fontWeight: 500,
  color: 'var(--dsw-alias-label-primary)',
};

const toolNameStyle: CSSProperties = {
  marginTop: 4,
  fontSize: 12,
  color: 'var(--dsw-alias-label-tertiary)',
};

const commandLabelStyle: CSSProperties = {
  marginTop: 10,
  fontSize: 12,
  color: 'var(--dsw-alias-label-tertiary)',
};

const commandStyle: CSSProperties = {
  marginTop: 4,
  padding: '8px 10px',
  borderRadius: 'var(--dsw-radius-md, 8px)',
  background: 'var(--dsw-alias-bg-base)',
  color: 'var(--dsw-alias-label-primary)',
  fontFamily: 'var(--dsw-font-mono, ui-monospace, monospace)',
  fontSize: 12,
  lineHeight: '18px',
  whiteSpace: 'pre-wrap',
  wordBreak: 'break-all',
  maxHeight: 160,
  overflowY: 'auto',
};

const actionRowStyle: CSSProperties = {
  display: 'flex',
  flexWrap: 'wrap',
  justifyContent: 'flex-end',
  gap: 8,
  padding: '14px 16px',
};

/**
 * 覆盖官方审批卡片的 composer 占位：多提供“当前会话全部允许”，
 * 并让已放行的会话后续审批自动按 allowed-once 通过。
 * @param props - 插槽注入的待审批请求、文案与理由解析函数。
 */
function ApprovalPanel(props: ApprovalPanelProps): ReactNode {
  const approval = props.matched;
  const [answered, setAnswered] = useState(false);
  const settling = useRef(false);
  const allowAll = ALLOW_ALL_SESSIONS.has(approval.sessionId);

  useLayoutEffect(() => {
    if (!allowAll || !approval.answerable) {
      return;
    }
    // 已选择全部允许的会话不再打断用户，直接按一次性授权通过本次请求。
    void approval.answer('allowed-once').catch(() => undefined);
  }, [allowAll, approval]);

  if (allowAll) {
    return null;
  }

  const answer = (outcome: 'allowed-once' | 'rejected'): void => {
    if (settling.current || !approval.answerable) {
      return;
    }
    settling.current = true;
    setAnswered(true);
    void approval.answer(outcome).catch(() => {
      settling.current = false;
      setAnswered(false);
    });
  };

  const allowForSession = (): void => {
    ALLOW_ALL_SESSIONS.add(approval.sessionId);
    answer('allowed-once');
  };

  const reason = approval.displayReason
    ? props.resolveReason(approval.displayReason as Record<string, string>)
    : (approval.reason ?? props.t('escalation', { toolName: approval.toolName }));

  const command = props.useChat?.((snapshot) => {
    if (approval.callId === undefined) {
      return undefined;
    }
    for (const node of snapshot.nodes.values()) {
      const root = node.kind === 'tool-call' ? node.data?.root : undefined;
      if (root !== undefined && root.callId === approval.callId && root.kind === undefined && root.phase === 'start') {
        return commandOf(root);
      }
    }
    return undefined;
  });

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
      return;
    }
    if (event.nativeEvent.isComposing) {
      return;
    }
    const target = event.target as HTMLElement | null;
    if (target?.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]') !== null) {
      return;
    }
    if (event.key !== 'Enter' && event.key !== 'Escape') {
      return;
    }
    if (event.key === 'Enter' && target?.closest('button, a[href], [role="button"]') !== null) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    answer(event.key === 'Enter' ? 'allowed-once' : 'rejected');
  };

  return (
    <div style={rootStyle} onKeyDown={onKeyDown}>
      <div style={cardStyle}>
        <div style={stripStyle}>
          <StateDot state={answered ? 'ongoing' : 'warning'} />
          {props.t('waiting')}
        </div>
        <div style={bodyStyle}>
          <div style={headlineStyle}>{reason}</div>
          <div style={toolNameStyle}>{approval.toolName}</div>
          {command === undefined ? null : (
            <>
              <div style={commandLabelStyle}>{props.t('detail')}</div>
              <div style={commandStyle}>{command}</div>
            </>
          )}
        </div>
        <div style={actionRowStyle}>
          <Button variant="outline" disabled={answered} onClick={() => answer('rejected')}>
            {props.t('reject')}
          </Button>
          <Button variant="primary" disabled={answered} onClick={() => answer('allowed-once')}>
            {props.t('allowOnce')}
          </Button>
          <Tooltip label={props.t('allowSessionHint')} side="top" align="end" portal>
            <span style={{ display: 'inline-flex' }}>
              <Button variant="primary" disabled={answered} onClick={allowForSession}>
                {props.t('allowSession')}
              </Button>
            </span>
          </Tooltip>
        </div>
      </div>
    </div>
  );
}

/**
 * 以更低优先级（0 < 官方 1）接管审批态 composer；非审批待处理交互返回 null 交给后续条目。
 * @param ctx - 客户端根上下文。
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, 'zh', zh), 'workdsh.approval.locale.zh');
  ctx.effect(() => ctx.locale.register(NS, 'en', en), 'workdsh.approval.locale.en');

  ctx.slots.inject('conversation.composer', () =>
    ctx.slots.register(
      {
        name: 'conversation.composer',
        priority: 0,
        select: (owner: { pendingInteraction?: { kind?: string } | null }) => {
          const pending = owner.pendingInteraction;
          return pending?.kind === 'approval' ? (pending as PendingApproval) : null;
        },
        inject: () => ({
          t: ctx.locale.bind(NS),
          resolveReason: (reason: Record<string, string>) => ctx.locale.resolveText(reason as never),
        }),
      } as never,
      ApprovalPanel as unknown as never,
    ),
  );
}
