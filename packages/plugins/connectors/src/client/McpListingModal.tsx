import { Button, Icon, Input, Modal, Textarea } from 'workdsh-ui';
import * as React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { ConnectorListingItem, ConnectorListingOptions, ConnectorListingSceneNode } from '../listing.js';
import type { ConnectorConfigView, ConnectorSummary } from '../shared.js';
import type { ConnectorManagementClient } from './management.js';

const NODE_GROUPS = [['self', '本级节点'], ['up', '上级节点'], ['peer', '同级节点'], ['down', '下级节点']] as const;
/** 与 Web McpTool.data TRANSPORT_OPTIONS 同口径；界面文案中文化。 */
const TRANSPORT_OPTIONS = [
  { value: 'http', label: 'Streamable HTTP（远程）' },
  { value: 'sse', label: 'SSE（服务推送）' },
  { value: 'stdio', label: 'stdio（本地进程）' },
] as const;
type ListingTransport = (typeof TRANSPORT_OPTIONS)[number]['value'];
const serviceIdPattern = /^[a-zA-Z][a-zA-Z0-9_-]*$/u;
const nameMax = 40;
const descriptionMax = 200;
const reasonMax = 200;
const endpointMax = 200;

type HeaderRow = { readonly key: string; readonly value: string };

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : 'MCP 上架申请失败，请重试。';
}

function labelIndex(nodes: readonly ConnectorListingSceneNode[], into = new Map<string, string>()): Map<string, string> {
  for (const node of nodes) {
    into.set(node.value, node.label);
    labelIndex(node.children, into);
  }
  return into;
}

function transportOf(value: string | undefined): ListingTransport {
  if (value === 'stdio') return 'stdio';
  if (value === 'sse') return 'sse';
  return 'http';
}

/** 非 stdio 时把键值行序列化为后台 requestHeaders（JSON 数组字符串）。 */
function headersPayload(rows: readonly HeaderRow[]): string | undefined {
  const cleaned = rows
    .map(row => ({ key: row.key.trim(), value: row.value.trim() }))
    .filter(row => row.key && row.value);
  return cleaned.length ? JSON.stringify(cleaned) : undefined;
}

export function McpListingModal({
  open, management, options, optionsError, onReloadOptions, seed, seedConfig, listingSeed, onClose, onSubmitted,
}: {
  readonly open: boolean;
  readonly management: ConnectorManagementClient;
  readonly options?: ConnectorListingOptions;
  readonly optionsError?: string;
  readonly onReloadOptions: () => void;
  /** 本机自建 MCP：从「我的创建」带入标题与连接配置。 */
  readonly seed?: ConnectorSummary;
  readonly seedConfig?: ConnectorConfigView;
  /** 「我的申请」编辑回显：带入上架台账已有字段。 */
  readonly listingSeed?: ConnectorListingItem;
  readonly onClose: () => void;
  readonly onSubmitted: () => void | Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [iconUrl, setIconUrl] = useState<string>();
  const [iconBusy, setIconBusy] = useState(false);
  const [iconError, setIconError] = useState('');
  const maximumIconBytes = 2 * 1024 * 1024;
  const iconTypes = new Set(['image/png', 'image/jpeg']);
  const [name, setName] = useState('');
  const [serviceId, setServiceId] = useState('');
  const [version, setVersion] = useState('v1.0.0');
  const [transport, setTransport] = useState<ListingTransport>('http');
  const [endpoint, setEndpoint] = useState('');
  const [command, setCommand] = useState('');
  const [args, setArgs] = useState('');
  const [headerRows, setHeaderRows] = useState<readonly HeaderRow[]>([]);
  const [description, setDescription] = useState('');
  const [sceneIds, setSceneIds] = useState<readonly string[]>([]);
  const [sourceNode, setSourceNode] = useState('');
  const [tags, setTags] = useState<readonly string[]>([]);
  const [tagDraft, setTagDraft] = useState('');
  const [isPublic, setIsPublic] = useState('');
  const [reason, setReason] = useState('');
  const [sceneOpen, setSceneOpen] = useState(false);
  const [nodeOpen, setNodeOpen] = useState(false);
  const [transportOpen, setTransportOpen] = useState(false);
  const [collapsed, setCollapsed] = useState<readonly string[]>([]);
  const iconInput = useRef<HTMLInputElement>(null);
  const tagInput = useRef<HTMLInputElement>(null);
  const sceneWrap = useRef<HTMLDivElement>(null);
  const nodeWrap = useRef<HTMLDivElement>(null);
  const transportWrap = useRef<HTMLDivElement>(null);

  const sceneLabels = useMemo(() => labelIndex(options?.scenes ?? []), [options?.scenes]);
  const defaultNode = useMemo(() => {
    const nodes = options?.nodes ?? [];
    return nodes.find(node => node.nodeType === 'self') ?? nodes[0];
  }, [options?.nodes]);
  const isStdio = transport === 'stdio';

  useEffect(() => {
    if (!open) return;
    setError('');
    setTagDraft('');
    setSceneOpen(false);
    setNodeOpen(false);
    setTransportOpen(false);
    setCollapsed([]);
    setIconBusy(false);
    setIconError('');
    setBusy(false);
    setHeaderRows([]);
    if (listingSeed) {
      setName(listingSeed.title);
      setServiceId(listingSeed.serviceId ?? '');
      setVersion(listingSeed.version?.trim() || 'v1.0.0');
      setTransport(transportOf(listingSeed.transport));
      setEndpoint(listingSeed.endpoint ?? '');
      setCommand(listingSeed.command ?? '');
      setArgs(listingSeed.args ?? '');
      setDescription(listingSeed.description ?? '');
      setSceneIds(listingSeed.scenes ?? []);
      setTags(listingSeed.tags ?? []);
      setReason(listingSeed.reason ?? '');
      setIconUrl(listingSeed.icon);
      setSourceNode(listingSeed.sourceNode ?? defaultNode?.value ?? '');
      setIsPublic(listingSeed.isPublic ?? options?.publicOptions[0]?.value ?? '1');
      return;
    }
    setName(seed?.title ?? '');
    setServiceId(seed?.serverName ?? '');
    setVersion('v1.0.0');
    const nextTransport = transportOf(seedConfig?.transport ?? seed?.transport);
    setTransport(nextTransport);
    setEndpoint(seedConfig?.url ?? '');
    setCommand(seedConfig?.command ?? '');
    setArgs((seedConfig?.args ?? []).join('\n'));
    setDescription(seed?.description ?? '');
    setSceneIds([]);
    setTags([]);
    setReason('');
    setIconUrl(undefined);
    setSourceNode(defaultNode?.value ?? '');
    setIsPublic(options?.publicOptions[0]?.value ?? '1');
  }, [open, seed, seedConfig, listingSeed, defaultNode, options]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!sceneWrap.current?.contains(target)) setSceneOpen(false);
      if (!nodeWrap.current?.contains(target)) setNodeOpen(false);
      if (!transportWrap.current?.contains(target)) setTransportOpen(false);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);
  const closeOtherPickers = (keep: 'scene' | 'node' | 'transport') => {
    if (keep !== 'scene') setSceneOpen(false);
    if (keep !== 'node') setNodeOpen(false);
    if (keep !== 'transport') setTransportOpen(false);
  };

  const chooseIcon = async (file: File) => {
    setIconError('');
    if (!iconTypes.has(file.type) && !/\.(?:png|jpe?g)$/iu.test(file.name)) {
      setIconError('图标仅支持 png、jpg、jpeg 格式。');
      return;
    }
    if (file.size > maximumIconBytes) { setIconError('图标不得超过 2 MiB。'); return; }
    setIconBusy(true);
    try { setIconUrl((await management.uploadListingIcon(file)).url); }
    catch (cause) { setIconError(messageOf(cause)); }
    finally { setIconBusy(false); }
  };

  const validate = (): string | undefined => {
    if (!name.trim()) return '请填写显示名称。';
    if (!serviceIdPattern.test(serviceId.trim())) return '服务标识需以字母开头，仅支持字母、数字、下划线和中划线。';
    if (!version.trim()) return '请填写版本号。';
    if (!sceneIds.length) return '请选择所属业务场景。';
    if (!sourceNode) return '请选择来源节点。';
    if (isStdio && !command.trim()) return '请输入启动命令。';
    if (!isStdio && !endpoint.trim()) return '请输入 MCP URL。';
    if (!description.trim()) return '请填写说明。';
    if (description.trim().length > descriptionMax) return `说明不得超过 ${descriptionMax} 字。`;
    if (!isPublic) return '请选择是否公开。';
    if (!reason.trim()) return '请填写申请说明。';
    if (reason.trim().length > reasonMax) return `申请说明不得超过 ${reasonMax} 字。`;
    return undefined;
  };

  const submit = async () => {
    if (busy) return;
    const invalid = validate();
    if (invalid) { setError(invalid); return; }
    setBusy(true); setError('');
    try {
      const requestHeaders = isStdio ? undefined : headersPayload(headerRows);
      await management.submitListing({
        name: name.trim(),
        serviceId: serviceId.trim(),
        version: version.trim(),
        transport,
        description: description.trim(),
        bizScene: sceneIds.join(','),
        sourceNode,
        tags: tags.join(','),
        isPublic,
        reason: reason.trim(),
        ...(isStdio
          ? { command: command.trim(), args: args.split(/\r?\n/u).map(line => line.trim()).filter(Boolean).join('\n') }
          : { endpoint: endpoint.trim(), ...(requestHeaders ? { requestHeaders } : {}) }),
        ...(iconUrl ? { icon: iconUrl } : {}),
      });
      onClose();
      await onSubmitted();
    } catch (cause) {
      setError(messageOf(cause));
    } finally { setBusy(false); }
  };

  const renderSceneNode = (node: ConnectorListingSceneNode, depth: number): React.ReactNode => {
    const checked = sceneIds.includes(node.value);
    const hasChildren = node.children.length > 0;
    const expanded = !collapsed.includes(node.value);
    return <div key={node.value} className="scene-node">
      <div className="scene-row" style={{ paddingLeft: depth * 22 }}>
        {hasChildren
          ? <button type="button" className={`scene-expand${expanded ? ' open' : ''}`} onClick={() => setCollapsed(current => expanded ? [...current, node.value] : current.filter(id => id !== node.value))}>▸</button>
          : <span className="scene-expand placeholder" aria-hidden />}
        <label className="scene-label">
          <input type="checkbox" checked={checked} onChange={() => setSceneIds(current => checked ? current.filter(id => id !== node.value) : [...current, node.value])} />
          <span>{node.label}</span>
        </label>
      </div>
      {hasChildren && expanded ? node.children.map(child => renderSceneNode(child, depth + 1)) : null}
    </div>;
  };

  const selectedSceneLabels = sceneIds.map(id => sceneLabels.get(id)).filter((label): label is string => Boolean(label));
  const nodes = options?.nodes ?? [];
  const sourceNodeLabel = nodes.find(node => node.value === sourceNode)?.label;
  const transportLabel = TRANSPORT_OPTIONS.find(option => option.value === transport)?.label;

  return <Modal open={open} label={listingSeed ? '编辑上架申请' : 'MCP 上架申请'} className="connector-listing-dialog" onClose={() => { if (!busy) onClose(); }}>
    <header className="listing-header"><h2>{listingSeed ? '编辑上架申请' : 'MCP 上架申请'}</h2><p>{listingSeed ? '已回填原申请信息，确认后重新提交；审批通过后可在「连接器市场」安装。' : '提交后进入审批流程，审批通过后可在「连接器市场」安装到本机。'}</p></header>
    <div className="listing-content">
      {listingSeed?.comments?.trim() && (String(listingSeed.status ?? '') === '4' || /驳回|拒绝|不通过/u.test(listingSeed.statusText ?? ''))
        ? <p className="error listing-reject-reason" role="status">驳回原因：{listingSeed.comments.trim()}</p>
        : null}
      {listingSeed?.offlineReason?.trim() && String(listingSeed.status ?? '') === '5'
        ? <p className="error listing-reject-reason" role="status">下架原因：{listingSeed.offlineReason.trim()}</p>
        : null}
      <section className="listing-section">
        <h3><i aria-hidden />基础信息</h3>
        <div className="listing-icon-field">
          <div className="listing-icon" aria-hidden>{iconUrl ? <img src={iconUrl} alt="" /> : (name.trim().charAt(0) || 'M')}</div>
          <div className="listing-icon-actions">
            <div className="listing-icon-buttons">
              <Button onClick={() => iconInput.current?.click()} disabled={iconBusy || busy || !open}>{iconBusy ? '正在上传…' : '选择图标'}</Button>
              {iconUrl ? <Button onClick={() => setIconUrl(undefined)} disabled={iconBusy || busy}>清除</Button> : null}
            </div>
            <small>点击上传图片；未上传时列表展示名称首字。支持 png、jpg、jpeg，≤2 MiB。</small>
            {iconError ? <p className="error" role="alert">{iconError}</p> : null}
          </div>
          <input ref={iconInput} className="visually-hidden" type="file" accept=".png,.jpg,.jpeg,image/png,image/jpeg"
            onChange={event => { const file = event.currentTarget.files?.[0]; if (file) void chooseIcon(file); event.currentTarget.value = ''; }} />
        </div>
        <div className="listing-grid">
          <label className="listing-field"><span><em>*</em>显示名称</span>
            <Input aria-label="显示名称" maxLength={nameMax} placeholder="请输入显示名称" value={name} onChange={event => setName(event.currentTarget.value)} />
          </label>
          <label className="listing-field"><span><em>*</em>服务标识</span>
            <Input aria-label="服务标识" maxLength={40} placeholder="如 chrome-devtools / vehicle-info" value={serviceId} onChange={event => setServiceId(event.currentTarget.value)} />
            <small>唯一标识；比较时忽略大小写与首尾空格</small>
          </label>
          <label className="listing-field"><span><em>*</em>版本</span>
            <Input aria-label="版本" maxLength={64} placeholder="如 v1.0.0" value={version} onChange={event => setVersion(event.currentTarget.value)} />
          </label>

          <div className="listing-field"><span><em>*</em>所属业务场景</span>
            <div className="scene-select" ref={sceneWrap}>
              <button type="button" className={`scene-trigger${sceneOpen ? ' open' : ''}`} aria-haspopup="tree" aria-expanded={sceneOpen} onClick={() => { closeOtherPickers('scene'); setSceneOpen(value => !value); }}>
                <span className={selectedSceneLabels.length ? '' : 'placeholder'}>{selectedSceneLabels.length ? selectedSceneLabels.join('、') : '请选择业务场景（可含一级）'}</span>
                <Icon name="chevron" size={14} />
              </button>
              {sceneOpen ? <div className="scene-panel" role="tree" aria-label="业务场景">
                {(options?.scenes ?? []).length ? (options?.scenes ?? []).map(node => renderSceneNode(node, 0)) : <p className="muted">暂无可选业务场景。</p>}
              </div> : null}
            </div>
            <small>勾选二级场景时请同时勾选一级父场景；已选项全部回显</small>
          </div>
          <div className="listing-field"><span><em>*</em>来源节点</span>
            <div className="scene-select" ref={nodeWrap}>
              <button type="button" className={`scene-trigger${nodeOpen ? ' open' : ''}`} aria-haspopup="listbox" aria-expanded={nodeOpen} onClick={() => { closeOtherPickers('node'); setNodeOpen(value => !value); }}>
                <span className={sourceNodeLabel ? '' : 'placeholder'}>{sourceNodeLabel || '请选择来源节点'}</span>
                <Icon name="chevron" size={14} />
              </button>
              {nodeOpen ? <div className="scene-panel" role="listbox" aria-label="来源节点">
                {nodes.length
                  ? NODE_GROUPS.map(([type, label]) => {
                    const group = nodes.filter(node => node.nodeType === type);
                    return group.length ? <div key={type}>
                      <div className="scene-group">{label}</div>
                      {group.map(node => <button type="button" key={node.value} role="option" aria-selected={sourceNode === node.value} className={`scene-option${sourceNode === node.value ? ' selected' : ''}`} onClick={() => { setSourceNode(node.value); setNodeOpen(false); }}>{node.label}</button>)}
                    </div> : null;
                  })
                  : <p className="muted">暂无可选来源节点。</p>}
              </div> : null}
            </div>
            <small>按节点类型分组（本级 / 上级 / 同级 / 下级）</small>
          </div>

          <div className="listing-field listing-field-wide"><span>标签</span>
            <div className="listing-tags" onClick={() => tagInput.current?.focus()}>
              {tags.map(tag => <span className="listing-tag" key={tag}>{tag}<button type="button" onClick={() => setTags(current => current.filter(item => item !== tag))}>×</button></span>)}
              <Input ref={tagInput} aria-label="标签" maxLength={40} placeholder="输入后回车添加标签" value={tagDraft} onChange={event => setTagDraft(event.currentTarget.value)}
                onKeyDown={event => {
                  if (event.key !== 'Enter') return;
                  event.preventDefault();
                  const value = tagDraft.trim();
                  if (!value) return;
                  if (!tags.includes(value)) setTags(current => [...current, value]);
                  setTagDraft('');
                }} />
            </div>
          </div>

          <div className="listing-field"><span><em>*</em>传输方式</span>
            <div className="scene-select" ref={transportWrap}>
              <button type="button" className={`scene-trigger${transportOpen ? ' open' : ''}`} aria-haspopup="listbox" aria-expanded={transportOpen} onClick={() => { closeOtherPickers('transport'); setTransportOpen(value => !value); }}>
                <span className={transportLabel ? '' : 'placeholder'}>{transportLabel || '请选择传输方式'}</span>
                <Icon name="chevron" size={14} />
              </button>
              {transportOpen ? <div className="scene-panel" role="listbox" aria-label="传输方式">
                {TRANSPORT_OPTIONS.map(option => <button type="button" key={option.value} role="option" aria-selected={transport === option.value} className={`scene-option${transport === option.value ? ' selected' : ''}`} onClick={() => { setTransport(option.value); setTransportOpen(false); }}>{option.label}</button>)}
              </div> : null}
            </div>
          </div>
          {isStdio
            ? <label className="listing-field"><span><em>*</em>启动命令</span>
              <Input aria-label="启动命令" placeholder="如 npx / node / python" value={command} onChange={event => setCommand(event.currentTarget.value)} />
            </label>
            : <label className="listing-field"><span><em>*</em>MCP URL</span>
              <Input aria-label="MCP URL" maxLength={endpointMax} placeholder="https://example.com/mcp" value={endpoint} onChange={event => setEndpoint(event.currentTarget.value)} />
            </label>}

          {isStdio
            ? <label className="listing-field listing-field-wide"><span>参数（每行一个）</span>
              <Textarea aria-label="参数" className="listing-textarea" placeholder="如 mcp-fetch@latest" value={args} onChange={event => setArgs(event.currentTarget.value)} />
            </label>
            : <div className="listing-field listing-field-wide">
              <span>请求头</span>
              <small>可自定义 Authorization、API-Key 等；敏感值仅保存在服务端。</small>
              <div className="header-kv-list">
                {headerRows.map((row, index) => <div className="header-kv-row" key={`header-${index}`}>
                  <Input aria-label={`请求头名 ${index + 1}`} maxLength={80} placeholder="Header 名，如 Authorization" value={row.key}
                    onChange={event => {
                      const key = event.currentTarget.value;
                      setHeaderRows(current => current.map((item, at) => at === index ? { ...item, key } : item));
                    }} />
                  <Input aria-label={`请求头值 ${index + 1}`} maxLength={500} placeholder="Header 值" value={row.value}
                    onChange={event => {
                      const value = event.currentTarget.value;
                      setHeaderRows(current => current.map((item, at) => at === index ? { ...item, value } : item));
                    }} />
                  <Button tone="danger" className="header-remove" onClick={() => setHeaderRows(current => current.filter((_, at) => at !== index))}>删除</Button>
                </div>)}
                <Button className="header-add" onClick={() => setHeaderRows(current => [...current, { key: '', value: '' }])}>添加请求头</Button>
              </div>
            </div>}

          <label className="listing-field listing-field-wide"><span><em>*</em>说明</span>
            <Textarea aria-label="说明" className="listing-textarea" maxLength={descriptionMax} placeholder="简要描述该 MCP 服务提供的工具能力" value={description} onChange={event => setDescription(event.currentTarget.value)} />
            <small className="listing-counter">{description.length} / {descriptionMax}</small>
          </label>

          <div className="listing-field listing-field-wide"><span><em>*</em>是否公开</span>
            <div className="listing-radio-group" role="radiogroup">
              {(options?.publicOptions ?? [{ value: '1', label: '公开' }, { value: '0', label: '非公开' }]).map(option => <label key={option.value} className="listing-radio">
                <input type="radio" name="mcp-listing-public" value={option.value} checked={isPublic === option.value} onChange={() => setIsPublic(option.value)} />
                <span>{option.label}</span>
              </label>)}
            </div>
            <small>公开资产所有用户可见；非公开资产仅授权对象可使用</small>
          </div>

          <label className="listing-field listing-field-wide"><span><em>*</em>申请说明</span>
            <Textarea aria-label="申请说明" className="listing-textarea" maxLength={reasonMax} placeholder="请说明上架理由、适用范围与测试情况" value={reason} onChange={event => setReason(event.currentTarget.value)} />
            <small className="listing-counter">{reason.length} / {reasonMax}</small>
          </label>
        </div>
      </section>
      {optionsError ? <p className="error" role="alert">表单字典加载失败：{optionsError}<Button onClick={onReloadOptions}>重试</Button></p> : null}
      {!options && !optionsError ? <p className="muted" role="status">正在读取表单字典…</p> : null}
    </div>
    {error ? <div className="listing-error-banner" role="alert">{error}</div> : null}
    <footer className="listing-footer">
      <Button onClick={onClose} disabled={busy}>取消</Button>
      <Button variant="primary" className="listing-submit" disabled={busy || iconBusy} onClick={() => void submit()}>{busy ? '正在提交…' : '提交申请'}</Button>
    </footer>
  </Modal>;
}
