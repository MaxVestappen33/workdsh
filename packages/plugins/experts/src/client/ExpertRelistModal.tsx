import { Button, Modal, Textarea } from 'workdsh-ui';
import * as React from 'react';
import { useEffect, useState } from 'react';

/** 草稿 / 已驳回 / 已下架专家再次上传上架：只需填写上架说明。 */
export function ExpertRelistModal({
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
  return <Modal open label="再次上传上架" className="expert-listing-dialog" onClose={() => { if (!busy) onClose(); }}>
    <header className="listing-header">
      <h2>再次上传上架</h2>
      <p>「{expertName}」将重新进入审批；通过后可在「{kindLabel}市场」安装到本机。</p>
    </header>
    <div className="listing-content">
      <label className="listing-field listing-field-wide">
        <span><em>*</em>上架说明</span>
        <Textarea aria-label="上架说明" className="listing-textarea" maxLength={200} placeholder="请说明申请理由、适用范围与测试情况" value={reason} onChange={event => setReason(event.currentTarget.value)} />
        <small className="listing-counter">{reason.length} / 200</small>
      </label>
    </div>
    {error ? <div className="listing-error-banner" role="alert">{error}</div> : null}
    <footer className="listing-footer">
      <Button onClick={onClose} disabled={busy}>取消</Button>
      <Button variant="primary" className="listing-submit" disabled={busy || !reason.trim()}
        onClick={() => void onSubmit(reason.trim())}>
        {busy ? '提交中…' : '提交申请'}
      </Button>
    </footer>
  </Modal>;
}
