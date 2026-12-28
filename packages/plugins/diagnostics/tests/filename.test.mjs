import assert from 'node:assert/strict';
import test from 'node:test';
import { sessionLogDownloadFileName } from '../dist/index.js';

test('会话日志下载文件名：警务助手会话日志-版本号-会话ID.zip', () => {
  assert.equal(
    sessionLogDownloadFileName('1.0.14', '3ddcf297-6605-4d72-b33d-2f83e22f17ce'),
    '警务助手会话日志-1.0.14-3ddcf297-6605-4d72-b33d-2f83e22f17ce.zip',
  );
});

test('文件名非法字符被替换为下划线', () => {
  assert.equal(sessionLogDownloadFileName('../1.0.14', 'a/b'), '警务助手会话日志-.._1.0.14-a_b.zip');
});

test('会话ID带 session- 前缀时去掉前缀', () => {
  assert.equal(
    sessionLogDownloadFileName('1.0.14', 'session-3ddcf297-6605-4d72-b33d-2f83e22f17ce'),
    '警务助手会话日志-1.0.14-3ddcf297-6605-4d72-b33d-2f83e22f17ce.zip',
  );
});
