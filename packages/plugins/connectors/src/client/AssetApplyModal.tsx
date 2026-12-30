import { Button, Modal, Textarea } from 'workdsh-ui';
import * as React from 'react';
import { useEffect, useState } from 'react';

export type AssetApplyMode = 'apply' | 'withdraw';

export function AssetApplyModal({
  open, mode, assetName, busy, error, onClose, onSubmit,
}: {
  readonly open: boolean;
  readonly mode: AssetApplyMode;
  readonly assetName: string;
  readonly busy?: boolean;
  readonly error?: string;
  readonly onClose: () => void;
  readonly onSubmit: (reason: string) => void | Promise<void>;
}) {
  const [reason, setReason] = useState('');
  useEffect(() => {
    if (open) setReason('');
  }, [open, mode, assetName]);
  if (!open) return null;
  const applying = mode === 'apply';
  return <Modal open label={applying ? '授权申请' : '取消申请'} className="connector-listing-dialog" onClose={() => { if (!busy) onClose(); }}>
    <header className="listing-header">
      <h2>{applying ? '授权申请' : '取消申请'}</h2>
      <p>{applying ? `申请使用「${assetName}」，提交后等待审批。` : `撤回「${assetName}」的待审批授权申请。`}</p>
    </header>
    <div className="listing-content">
      {applying ? <label className="listing-field listing-field-wide">
        <span><em>*</em>申请说明</span>
        <Textarea aria-label="申请说明" className="listing-textarea" maxLength={200} placeholder="请说明申请理由、适用范围与测试情况" value={reason} onChange={event => setReason(event.currentTarget.value)} />
        <small className="listing-counter">{reason.length} / 200</small>
      </label> : <p className="muted">确认后将撤回当前待审批申请，可稍后再重新申请。</p>}
    </div>
    {error ? <div className="listing-error-banner" role="alert">{error}</div> : null}
    <footer className="listing-footer">
      <Button onClick={onClose} disabled={busy}>取消</Button>
      <Button variant="primary" className="listing-submit" disabled={busy || (applying && !reason.trim())}
        onClick={() => void onSubmit(reason.trim())}>
        {busy ? '提交中…' : applying ? '提交申请' : '确认撤回'}
      </Button>
    </footer>
  </Modal>;
}
