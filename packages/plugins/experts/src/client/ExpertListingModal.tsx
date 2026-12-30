import { useEffect, useMemo, useRef, useState } from 'react';
import * as React from 'react';
import { Button, Icon, Input, Modal, Textarea } from 'workdsh-ui';
import type { ExpertListingOptions, ImportPreview, ListingSceneNode, MyListingSummary, RemoteExpertType } from '../shared.js';
import type { ExpertManagementClient } from './management.js';

/**
 * 专家/专家团上架申请（对齐 Web ExpertAddModal / ExpertGroupFormModal + listingRequest）。
 *
 * 下拉采用技能页 scene-select 浮层；可直接上传 `.expert.zip`，不必先创建本机草稿。
 * 从「我的申请」编辑时带入 listingSeed，提交时写入后台 id。
 */

const MAX_ICON_BYTES = 2 * 1024 * 1024;
const MAX_PACKAGE_BYTES = 10 * 1024 * 1024;
const REASON_MAX = 200;
const NODE_GROUPS: ReadonlyArray<readonly [string, string]> = [['self', '本级节点'], ['up', '上级节点'], ['peer', '同级节点'], ['down', '下级节点']];

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : '上架申请提交失败，请重试。';
}

function sizeOf(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KiB` : `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
}

function labelIndex(nodes: readonly ListingSceneNode[], into = new Map<string, string>()): Map<string, string> {
  for (const node of nodes) {
    into.set(node.value, node.label);
    labelIndex(node.children, into);
  }
  return into;
}

export function ExpertListingModal({
  expertType, expertId, listingSeed, management, onClose, onSubmitted,
}: {
  readonly expertType: RemoteExpertType;
  readonly expertId?: string;
  /** 编辑回显：从「我的申请」带入已有上架档案字段。 */
  readonly listingSeed?: MyListingSummary;
  readonly management: ExpertManagementClient;
  readonly onClose: () => void;
  readonly onSubmitted: (message: string) => void;
}) {
  const isTeam = expertType === 'team';
  const kindLabel = isTeam ? '专家团' : '专家';
  const editRemoteId = listingSeed?.remoteId.trim() || undefined;
  const [options, setOptions] = useState<ExpertListingOptions>();
  const [optionsError, setOptionsError] = useState('');
  const [busy, setBusy] = useState(false);
  const [fileBusy, setFileBusy] = useState(false);
  const [error, setError] = useState('');
  const [dragging, setDragging] = useState(false);
  const [stagedId, setStagedId] = useState<string>();
  const [stagedFileName, setStagedFileName] = useState('');
  const [stagedBytes, setStagedBytes] = useState(0);
  const [preview, setPreview] = useState<ImportPreview>();
  const [iconDataUrl, setIconDataUrl] = useState<string>();
  const [iconError, setIconError] = useState('');
  const [name, setName] = useState('');
  const [version, setVersion] = useState('v1.0.0');
  const [sceneIds, setSceneIds] = useState<readonly string[]>([]);
  const [sourceNode, setSourceNode] = useState('');
  const [capability, setCapability] = useState('');
  const [description, setDescription] = useState('');
  const [skillIds, setSkillIds] = useState<readonly string[]>([]);
  const [mcpIds, setMcpIds] = useState<readonly string[]>([]);
  const [memberIds, setMemberIds] = useState<readonly string[]>([]);
  const [tags, setTags] = useState<readonly string[]>([]);
  const [tagDraft, setTagDraft] = useState('');
  const [owner, setOwner] = useState('');
  const [department, setDepartment] = useState('');
  const [isPublic, setIsPublic] = useState('1');
  const [reason, setReason] = useState('');
  const [sceneOpen, setSceneOpen] = useState(false);
  const [nodeOpen, setNodeOpen] = useState(false);
  const [skillOpen, setSkillOpen] = useState(false);
  const [mcpOpen, setMcpOpen] = useState(false);
  const [memberOpen, setMemberOpen] = useState(false);
  const [collapsed, setCollapsed] = useState<readonly string[]>([]);
  const iconInput = useRef<HTMLInputElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const tagInput = useRef<HTMLInputElement>(null);
  const sceneWrap = useRef<HTMLDivElement>(null);
  const nodeWrap = useRef<HTMLDivElement>(null);
  const skillWrap = useRef<HTMLDivElement>(null);
  const mcpWrap = useRef<HTMLDivElement>(null);
  const memberWrap = useRef<HTMLDivElement>(null);
  const seedExpertId = expertId?.trim() || undefined;

  const closeOtherPickers = (keep: 'scene' | 'node' | 'skill' | 'mcp' | 'member') => {
    if (keep !== 'scene') setSceneOpen(false);
    if (keep !== 'node') setNodeOpen(false);
    if (keep !== 'skill') setSkillOpen(false);
    if (keep !== 'mcp') setMcpOpen(false);
    if (keep !== 'member') setMemberOpen(false);
  };

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const loaded = await management.listingOptions();
        if (cancelled) return;
        setOptions(loaded);
        if (!loaded.available) setOptionsError(loaded.reason ?? '后台未接入。');
        const firstPublic = loaded.publicOptions[0];
        if (firstPublic) setIsPublic(current => current || firstPublic.value);
      } catch (cause) {
        if (!cancelled) setOptionsError(messageOf(cause));
      }
    })();
    return () => { cancelled = true; };
  }, [management]);

  useEffect(() => {
    if (!seedExpertId) return;
    let cancelled = false;
    void (async () => {
      try {
        const loaded = await management.get(seedExpertId);
        if (cancelled) return;
        const definition = loaded.revision?.definition ?? loaded.draft.definition;
        const packageIsTeam = definition.team !== undefined;
        if (isTeam !== packageIsTeam) {
          setError(`所选作品不是${kindLabel}，请更换或直接上传对应包。`);
          return;
        }
        setName(current => current.trim() ? current : definition.name);
        setCapability(current => current.trim() ? current : definition.role);
        setDescription(current => current.trim() ? current : definition.description);
        setTags(current => current.length ? current : definition.tags);
      } catch (cause) {
        if (!cancelled) setError(messageOf(cause));
      }
    })();
    return () => { cancelled = true; };
  }, [management, seedExpertId, isTeam, kindLabel]);

  useEffect(() => {
    if (!listingSeed) return;
    setName(listingSeed.name);
    setVersion(listingSeed.version?.trim() || 'v1.0.0');
    setCapability(listingSeed.capability ?? '');
    setDescription(listingSeed.description ?? listingSeed.capability ?? '');
    setTags(listingSeed.tags ?? []);
    setOwner(listingSeed.owner ?? '');
    setDepartment(listingSeed.department ?? '');
    setMemberIds(listingSeed.memberIds ?? []);
    setReason('');
  }, [listingSeed]);

  const defaultNode = useMemo(() => {
    const nodes = options?.nodes ?? [];
    return nodes.find(node => node.nodeType === 'self') ?? nodes[0];
  }, [options]);
  useEffect(() => {
    if (defaultNode) setSourceNode(current => current || defaultNode.value);
  }, [defaultNode]);

  useEffect(() => {
    const onPointer = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (sceneOpen && sceneWrap.current && !sceneWrap.current.contains(target)) setSceneOpen(false);
      if (nodeOpen && nodeWrap.current && !nodeWrap.current.contains(target)) setNodeOpen(false);
      if (skillOpen && skillWrap.current && !skillWrap.current.contains(target)) setSkillOpen(false);
      if (mcpOpen && mcpWrap.current && !mcpWrap.current.contains(target)) setMcpOpen(false);
      if (memberOpen && memberWrap.current && !memberWrap.current.contains(target)) setMemberOpen(false);
    };
    document.addEventListener('mousedown', onPointer);
    return () => document.removeEventListener('mousedown', onPointer);
  }, [sceneOpen, nodeOpen, skillOpen, mcpOpen, memberOpen]);

  const clearStaged = () => {
    setStagedId(undefined);
    setStagedFileName('');
    setStagedBytes(0);
    setPreview(undefined);
  };

  const inspect = async (files: FileList | readonly File[]) => {
    const file = files[0];
    if (!file) return;
    setFileBusy(true); setError('');
    try {
      if (!/\.zip$/iu.test(file.name) && file.type !== 'application/zip' && file.type !== 'application/x-zip-compressed') {
        throw new Error(`请上传 ${kindLabel} 的 .expert.zip 包。`);
      }
      if (file.size > MAX_PACKAGE_BYTES) throw new Error(`${kindLabel}包不得超过 10 MiB。`);
      const staged = await management.stageImport(file);
      const next = await management.previewImport(staged.uploadedArtifactRef);
      const packageIsTeam = next.candidate.team !== undefined;
      if (isTeam !== packageIsTeam) {
        throw new Error(packageIsTeam
          ? '上传的是专家团包，请改用「上架专家团」。'
          : '上传的是单专家包，请改用「上架专家」。');
      }
      if (next.issues.length > 0) {
        throw new Error(next.issues.map(issue => issue.message).join('；') || '专家包未通过校验。');
      }
      setStagedId(staged.uploadedArtifactRef);
      setStagedFileName(file.name);
      setStagedBytes(file.size);
      setPreview(next);
      setName(current => current.trim() ? current : next.candidate.name);
      setCapability(current => current.trim() ? current : next.candidate.role);
      setDescription(current => current.trim() ? current : next.candidate.description);
      setTags(current => current.length ? current : next.candidate.tags);
    } catch (cause) {
      clearStaged();
      setError(messageOf(cause));
    } finally {
      setFileBusy(false);
    }
  };

  const chooseIcon = async (file: File) => {
    setIconError('');
    if (!/^image\/(png|jpeg)$/u.test(file.type) && !/\.(?:png|jpe?g)$/iu.test(file.name)) {
      setIconError('图标仅支持 png、jpg、jpeg 格式。');
      return;
    }
    if (file.size > MAX_ICON_BYTES) { setIconError('图标不得超过 2 MiB。'); return; }
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? ''));
      reader.onerror = () => reject(new Error('图标读取失败。'));
      reader.readAsDataURL(file);
    }).catch((cause: unknown) => { setIconError(messageOf(cause)); return ''; });
    if (dataUrl) setIconDataUrl(dataUrl);
  };

  const addTag = () => {
    const value = tagDraft.trim();
    if (!value) return;
    if (!tags.includes(value)) setTags(current => [...current, value]);
    setTagDraft('');
  };

  const toggleId = (list: readonly string[], id: string, setter: (next: readonly string[]) => void) => {
    setter(list.includes(id) ? list.filter(item => item !== id) : [...list, id]);
  };

  const validate = (): string | undefined => {
    if (!stagedId && !seedExpertId) return editRemoteId ? `请重新上传${kindLabel}包文件。` : `请上传${kindLabel}包文件。`;
    if (!name.trim()) return '请填写显示名称。';
    if (!sourceNode) return '请选择来源节点。';
    if (isTeam) {
      if (!description.trim()) return '请填写说明。';
    } else if (!capability.trim()) {
      return '请填写专家说明。';
    }
    if (!owner.trim()) return '请填写负责人。';
    if (!department.trim()) return '请填写所属部门。';
    if (!isPublic) return '请选择是否公开。';
    if (!reason.trim()) return '请填写上架原因。';
    return undefined;
  };

  const submit = async () => {
    if (busy || fileBusy) return;
    const invalid = validate();
    if (invalid) { setError(invalid); return; }
    setBusy(true); setError('');
    const explanation = isTeam ? description.trim() : capability.trim();
    try {
      const message = await management.submitListing({
        expertType,
        name: name.trim(),
        version: version.trim(),
        sourceNode,
        capability: explanation,
        description: description.trim() || explanation,
        tags,
        owner: owner.trim(),
        department: department.trim(),
        isPublic,
        listed: true,
        reason: reason.trim(),
        ...(editRemoteId ? { remoteId: editRemoteId } : {}),
        ...(sceneIds.length ? { bizScene: sceneIds.join(',') } : {}),
        ...(!isTeam && skillIds.length ? { skillIds: skillIds.join(',') } : {}),
        ...(!isTeam && mcpIds.length ? { mcpIds: mcpIds.join(',') } : {}),
        ...(isTeam && memberIds.length ? { memberIds: memberIds.join(',') } : {}),
        ...(iconDataUrl === undefined ? {} : { iconDataUrl }),
        ...(stagedId ? { stagedId } : seedExpertId ? { expertId: seedExpertId } : {}),
      });
      onSubmitted(message);
    } catch (cause) {
      setError(messageOf(cause));
    } finally { setBusy(false); }
  };

  const nodes = options?.nodes ?? [];
  const scenes = options?.scenes ?? [];
  const sceneLabels = useMemo(() => labelIndex(scenes), [scenes]);
  const selectedSceneLabels = sceneIds.map(id => sceneLabels.get(id)).filter((label): label is string => Boolean(label));
  const sourceNodeLabel = nodes.find(node => node.value === sourceNode)?.label;
  const skillOptions = options?.skills ?? [];
  const mcpOptions = options?.mcps ?? [];
  const memberOptions = options?.members ?? [];
  const selectedSkillLabels = skillIds.map(id => skillOptions.find(option => option.value === id)?.label).filter((label): label is string => Boolean(label));
  const selectedMcpLabels = mcpIds.map(id => mcpOptions.find(option => option.value === id)?.label).filter((label): label is string => Boolean(label));
  const selectedMemberLabels = memberIds.map(id => memberOptions.find(option => option.value === id)?.label).filter((label): label is string => Boolean(label));
  const canClose = !busy && !fileBusy;

  const renderSceneNode = (node: ListingSceneNode, depth: number): React.ReactNode => {
    const hasChildren = node.children.length > 0;
    const checked = sceneIds.includes(node.value);
    const expanded = !collapsed.includes(node.value);
    return <div key={node.value} className="scene-node">
      <div className="scene-row" style={{ paddingLeft: depth * 22 }}>
        {hasChildren
          ? <button type="button" className={`scene-expand${expanded ? ' open' : ''}`} aria-label={expanded ? '收起' : '展开'} onClick={() => setCollapsed(current => expanded ? [...current, node.value] : current.filter(id => id !== node.value))}><Icon name="chevron" size={12} /></button>
          : <span className="scene-expand placeholder" aria-hidden />}
        <label className="scene-label">
          <input type="checkbox" checked={checked} onChange={() => toggleId(sceneIds, node.value, setSceneIds)} />
          <span>{node.label}</span>
        </label>
      </div>
      {hasChildren && expanded ? node.children.map(child => renderSceneNode(child, depth + 1)) : null}
    </div>;
  };

  const dialogTitle = editRemoteId ? `编辑${kindLabel}` : `${kindLabel}上架申请`;
  return <Modal open label={dialogTitle} className="expert-listing-dialog" onClose={() => { if (canClose) onClose(); }}>
    <header className="listing-header">
      <h2>{dialogTitle}</h2>
      <p>可直接上传 `.expert.zip`，不必先在本机创建；提交后进入审批，通过后可在专家中心安装。</p>
    </header>
    <div className="listing-content">
      {listingSeed?.comments?.trim() && (String(listingSeed.status ?? '') === '4' || /驳回|拒绝|不通过/u.test(listingSeed.statusLabel ?? ''))
        ? <p className="error listing-reject-reason" role="status">驳回原因：{listingSeed.comments.trim()}</p>
        : null}
      {listingSeed?.offlineReason?.trim() && String(listingSeed.status ?? '') === '5'
        ? <p className="error listing-reject-reason" role="status">下架原因：{listingSeed.offlineReason.trim()}</p>
        : null}
      <section className="listing-section">
        <h3><i aria-hidden />文件</h3>
        <div className="listing-field">
          <span>{seedExpertId && !stagedId ? null : <em>*</em>}{kindLabel}文件</span>
          {stagedId ? <div className="listing-file" data-testid="expert-listing-file">
            <div className="listing-file-main">
              <strong>{stagedFileName}</strong>
              <small>{sizeOf(stagedBytes)} · {preview?.candidate.name || kindLabel}</small>
              <small className="slug">{stagedId}</small>
            </div>
            <Button onClick={() => fileInput.current?.click()} disabled={busy || fileBusy}>重新选择</Button>
          </div> : <button type="button" className={`listing-dropzone${dragging ? ' dragging' : ''}`} disabled={fileBusy || busy}
            onClick={() => fileInput.current?.click()}
            onDragEnter={event => { event.preventDefault(); setDragging(true); }}
            onDragOver={event => event.preventDefault()}
            onDragLeave={event => { if (event.currentTarget === event.target) setDragging(false); }}
            onDrop={event => { event.preventDefault(); setDragging(false); void inspect(event.dataTransfer.files); }}>
            <span className="upload-glyph" aria-hidden>↥</span>
            <strong>{fileBusy ? '正在上传并预检…' : '拖拽文件或点击上传'}</strong>
            <small>{isTeam
              ? '仅可上传 1 个专家团发布包（.expert.zip），需含 manifest.json、expert.json、team.md、agents/'
              : '仅可上传 1 个单专家发布包（.expert.zip），需含 manifest.json、expert.json、.workdsh-expert/plugin.json、agents/'}</small>
          </button>}
          <input ref={fileInput} className="visually-hidden" type="file" accept=".zip,application/zip"
            onChange={event => { if (event.currentTarget.files) void inspect(event.currentTarget.files); event.currentTarget.value = ''; }} />
          {seedExpertId && !stagedId ? <small>未上传时将使用本机草稿「{name || seedExpertId}」自动打包；也可直接上传包文件替换。</small> : null}
          {!seedExpertId ? <small>压缩包须为标准 workdsh-expert 格式；{isTeam ? '勿上传单专家包' : '勿上传专家团包'}。</small> : null}
        </div>
      </section>

      <section className="listing-section">
        <h3><i aria-hidden />基础信息</h3>
        <div className="listing-icon-field">
          <div className="listing-icon" aria-hidden>{iconDataUrl ? <img src={iconDataUrl} alt="" /> : (name.trim().charAt(0) || '专')}</div>
          <div className="listing-icon-actions">
            <div className="listing-icon-buttons">
              <Button onClick={() => iconInput.current?.click()} disabled={busy || fileBusy}>{iconDataUrl ? '更换图标' : '选择图标'}</Button>
              {iconDataUrl ? <Button onClick={() => setIconDataUrl(undefined)} disabled={busy || fileBusy}>清除</Button> : null}
            </div>
            <small>点击上传图片；未上传时列表展示名称首字。支持 png、jpg、jpeg，≤2 MiB。</small>
            {iconError ? <p className="error" role="alert">{iconError}</p> : null}
          </div>
          <input ref={iconInput} className="visually-hidden" type="file" accept=".png,.jpg,.jpeg,image/png,image/jpeg"
            onChange={event => { const file = event.currentTarget.files?.[0]; if (file) void chooseIcon(file); event.currentTarget.value = ''; }} />
        </div>

        <div className="listing-grid">
          <label className="listing-field listing-field-wide"><span><em>*</em>显示名称</span>
            <Input aria-label="显示名称" maxLength={isTeam ? 100 : 40} placeholder={`请输入${kindLabel}名称`} value={name} onChange={event => setName(event.currentTarget.value)} />
          </label>
          <label className="listing-field listing-field-wide"><span>版本</span>
            <Input aria-label="版本" maxLength={64} placeholder="如 v1.0.0" value={version} onChange={event => setVersion(event.currentTarget.value)} />
          </label>

          <div className="listing-field"><span>所属业务场景</span>
            <div className="scene-select" ref={sceneWrap}>
              <button type="button" className={`scene-trigger${sceneOpen ? ' open' : ''}`} aria-haspopup="tree" aria-expanded={sceneOpen}
                onClick={() => { closeOtherPickers('scene'); setSceneOpen(value => !value); }}>
                <span className={selectedSceneLabels.length ? '' : 'placeholder'}>{selectedSceneLabels.length ? selectedSceneLabels.join('、') : '请选择业务场景（可含一级）'}</span>
                <Icon name="chevron" size={14} />
              </button>
              {sceneOpen ? <div className="scene-panel" role="tree" aria-label="业务场景">
                {scenes.length ? scenes.map(node => renderSceneNode(node, 0)) : <p className="muted">暂无可选业务场景。</p>}
              </div> : null}
            </div>
            <small>勾选二级场景时请同时勾选一级父场景；已选项全部回显</small>
          </div>

          <div className="listing-field"><span><em>*</em>来源节点</span>
            <div className="scene-select" ref={nodeWrap}>
              <button type="button" className={`scene-trigger${nodeOpen ? ' open' : ''}`} aria-haspopup="listbox" aria-expanded={nodeOpen}
                onClick={() => { closeOtherPickers('node'); setNodeOpen(value => !value); }}>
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

          {isTeam ? <>
            <div className="listing-field listing-field-wide"><span>成员专家</span>
              <div className="scene-select" ref={memberWrap}>
                <button type="button" className={`scene-trigger${memberOpen ? ' open' : ''}`} aria-haspopup="listbox" aria-expanded={memberOpen}
                  onClick={() => { closeOtherPickers('member'); setMemberOpen(value => !value); }}>
                  <span className={selectedMemberLabels.length ? '' : 'placeholder'}>{selectedMemberLabels.length ? selectedMemberLabels.join('、') : '可选：关联平台已上架专家；成员已写入发布包时可留空'}</span>
                  <Icon name="chevron" size={14} />
                </button>
                {memberOpen ? <div className="scene-panel" role="listbox" aria-label="成员专家" aria-multiselectable>
                  {memberOptions.length ? memberOptions.map(option => <label key={option.value} className="scene-label mcp-option">
                    <input type="checkbox" checked={memberIds.includes(option.value)} onChange={() => toggleId(memberIds, option.value, setMemberIds)} />
                    <span>{option.label}</span>
                  </label>) : <p className="muted">暂无已上架专家。</p>}
                </div> : null}
              </div>
            </div>
            <label className="listing-field listing-field-wide"><span><em>*</em>说明</span>
              <Textarea aria-label="说明" className="listing-textarea" maxLength={500} placeholder="描述该专家团的组合能力与用途" value={description} onChange={event => setDescription(event.currentTarget.value)} />
              <small className="listing-counter">{description.length} / 500</small>
            </label>
          </> : <>
            <label className="listing-field listing-field-wide"><span><em>*</em>专家说明</span>
              <Textarea aria-label="专家说明" className="listing-textarea" maxLength={500} placeholder="描述该智能体专家具备的专业能力" value={capability} onChange={event => setCapability(event.currentTarget.value)} />
              <small className="listing-counter">{capability.length} / 500</small>
            </label>
            <div className="listing-field"><span>关联技能</span>
              <div className="scene-select" ref={skillWrap}>
                <button type="button" className={`scene-trigger${skillOpen ? ' open' : ''}`} aria-haspopup="listbox" aria-expanded={skillOpen}
                  onClick={() => { closeOtherPickers('skill'); setSkillOpen(value => !value); }}>
                  <span className={selectedSkillLabels.length ? '' : 'placeholder'}>{selectedSkillLabels.length ? selectedSkillLabels.join('、') : '选择已上架技能'}</span>
                  <Icon name="chevron" size={14} />
                </button>
                {skillOpen ? <div className="scene-panel" role="listbox" aria-label="关联技能" aria-multiselectable>
                  {skillOptions.length ? skillOptions.map(option => <label key={option.value} className="scene-label mcp-option">
                    <input type="checkbox" checked={skillIds.includes(option.value)} onChange={() => toggleId(skillIds, option.value, setSkillIds)} />
                    <span>{option.label}</span>
                  </label>) : <p className="muted">暂无已上架技能。</p>}
                </div> : null}
              </div>
              <small>仅可选已上架技能</small>
            </div>
            <div className="listing-field"><span>关联 MCP</span>
              <div className="scene-select" ref={mcpWrap}>
                <button type="button" className={`scene-trigger${mcpOpen ? ' open' : ''}`} aria-haspopup="listbox" aria-expanded={mcpOpen}
                  onClick={() => { closeOtherPickers('mcp'); setMcpOpen(value => !value); }}>
                  <span className={selectedMcpLabels.length ? '' : 'placeholder'}>{selectedMcpLabels.length ? selectedMcpLabels.join('、') : '选择已上架 MCP'}</span>
                  <Icon name="chevron" size={14} />
                </button>
                {mcpOpen ? <div className="scene-panel" role="listbox" aria-label="关联 MCP" aria-multiselectable>
                  {mcpOptions.length ? mcpOptions.map(option => <label key={option.value} className="scene-label mcp-option">
                    <input type="checkbox" checked={mcpIds.includes(option.value)} onChange={() => toggleId(mcpIds, option.value, setMcpIds)} />
                    <span>{option.label}</span>
                  </label>) : <p className="muted">暂无已上架 MCP。</p>}
                </div> : null}
              </div>
              <small>仅可选已上架 MCP 工具</small>
            </div>
            <div className="listing-field listing-field-wide"><span>标签</span>
              <div className="listing-tags" onClick={() => tagInput.current?.focus()}>
                {tags.map(tag => <span className="listing-tag" key={tag}>{tag}<button type="button" aria-label={`移除标签 ${tag}`} onClick={() => setTags(current => current.filter(item => item !== tag))}>×</button></span>)}
                <Input ref={tagInput} aria-label="标签" placeholder="输入后回车添加标签" maxLength={40} value={tagDraft}
                  onChange={event => setTagDraft(event.currentTarget.value)}
                  onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); addTag(); } }} />
              </div>
            </div>
          </>}

          <label className="listing-field"><span><em>*</em>负责人</span>
            <Input aria-label="负责人" maxLength={64} placeholder="请输入负责人" value={owner} onChange={event => setOwner(event.currentTarget.value)} />
          </label>
          <label className="listing-field"><span><em>*</em>所属部门</span>
            <Input aria-label="所属部门" maxLength={64} placeholder="请输入所属部门" value={department} onChange={event => setDepartment(event.currentTarget.value)} />
          </label>

          <div className="listing-field listing-field-wide"><span><em>*</em>是否公开</span>
            <div className="listing-radio-group" role="radiogroup" aria-label="是否公开">
              {(options?.publicOptions.length ? options.publicOptions : [{ value: '1', label: '公开' }, { value: '0', label: '非公开' }]).map(option =>
                <label key={option.value} className="listing-radio">
                  <input type="radio" name="expert-listing-public" value={option.value} checked={isPublic === option.value} onChange={() => setIsPublic(option.value)} />
                  <span>{option.label}</span>
                </label>)}
            </div>
          </div>

          <label className="listing-field listing-field-wide"><span><em>*</em>上架原因</span>
            <Textarea aria-label="上架原因" className="listing-textarea" maxLength={REASON_MAX} placeholder="请说明上架理由、适用范围与测试情况" value={reason} onChange={event => setReason(event.currentTarget.value)} />
            <small className="listing-counter">{reason.length} / {REASON_MAX}</small>
          </label>
        </div>
      </section>

      {optionsError ? <p className="error" role="alert">表单字典加载失败：{optionsError}</p> : null}
      {!options && !optionsError ? <p className="muted" role="status">正在读取表单字典…</p> : null}
    </div>
    {error ? <div className="listing-error-banner" role="alert">{error}</div> : null}
    <footer className="listing-footer">
      <Button onClick={onClose} disabled={!canClose}>取消</Button>
      <Button variant="primary" className="listing-submit" disabled={busy || fileBusy || (!stagedId && !seedExpertId)} onClick={() => void submit()}>
        {busy ? '正在提交…' : '提交申请'}
      </Button>
    </footer>
  </Modal>;
}
