import { Button, Modal, Textarea } from 'workdsh-ui';
import * as React from 'react';
import { useEffect, useState } from 'react';

/** 已上架专家/专家团下架：必须填写下架原因。 */
export function ExpertOfflineModal({
  open, expertName, kindLabel = '专家', busy, error, onClose, onSubmit,
}: {
  readonly open: boolean;
  readonly expertName: string;
  readonly kindLabel?: string;
  readonly busy?: boolean;
  readonly error?: string;
  readonly onClose: () => void;
  readonly onSubmit: (reason: string) => void | Promise<void>;
}) {
  const [reason, setReason] = useState('');
  useEffect(() => {
    if (open) setReason('');
  }, [open, expertName]);
  if (!open) return null;
  return <Modal open label={`下架${kindLabel}`} className="expert-listing-dialog" onClose={() => { if (!busy) onClose(); }}>
    <header className="listing-header">
      <h2>下架{kindLabel}</h2>
      <p>下架「{expertName}」后市场将不可再安装；本机已装用户仍可保留。下架后可删除、编辑或再次上传。</p>
    </header>
    <div className="listing-content">
      <label className="listing-field listing-field-wide">
        <span><em>*</em>下架原因</span>
        <Textarea aria-label="下架原因" className="listing-textarea" maxLength={200} placeholder="请说明下架原因" value={reason} onChange={event => setReason(event.currentTarget.value)} />
        <small className="listing-counter">{reason.length} / 200</small>
      </label>
    </div>
    {error ? <div className="listing-error-banner" role="alert">{error}</div> : null}
    <footer className="listing-footer">
      <Button onClick={onClose} disabled={busy}>取消</Button>
      <Button variant="primary" className="listing-submit" disabled={busy || !reason.trim()}
        onClick={() => void onSubmit(reason.trim())}>
        {busy ? '下架中…' : '确认下架'}
      </Button>
    </footer>
  </Modal>;
}
