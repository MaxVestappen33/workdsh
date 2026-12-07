import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CLOUD_LIBRARY_DEFAULT_PATHS, CLOUD_LIBRARY_LIMITS, CLOUD_LIBRARY_UPLOAD_PATH, CLOUD_PREVIEW_BYTES, CLOUD_RESOURCE_DEFAULT_PATHS,
  cloudLibraryRecordKey, cloudLibraryUsedBytes, cloudMediaType, isCloudDisconnected, mapCloudError,
  normalizeResourceSortField, normalizeResourceSortOrder, normalizeResourceSource, normalizeResourceSourceFilter,
  parseCloudResourceBatchDelete, parseCloudResourceCheck, parseCloudResourcePage, parseCloudResourceQuota,
  parseCloudResourceUrl, parsePresentedActionUrl,
} from '../dist/index.js';

test('云端资料库坐标只接受 present.open 与完整 sessionId/seq/index', () => {
  assert.deepEqual(parsePresentedActionUrl('api/present.open?sessionId=session-123&seq=4&index=0'), { sessionId: 'session-123', seq: 4, index: 0 });
  assert.deepEqual(parsePresentedActionUrl('http://127.0.0.1:3000/api/present.open?sessionId=abc&seq=0&index=12'), { sessionId: 'abc', seq: 0, index: 12 });
  assert.equal(parsePresentedActionUrl('api/present.host?sessionId=abc&seq=1&index=0'), undefined);
  assert.equal(parsePresentedActionUrl('api/present.open?sessionId=&seq=1&index=0'), undefined);
  assert.equal(parsePresentedActionUrl('api/present.open?sessionId=abc&seq=-1&index=0'), undefined);
  assert.equal(parsePresentedActionUrl('api/present.open?sessionId=abc&seq=1'), undefined);
  assert.equal(parsePresentedActionUrl(undefined), undefined);
});

test('上传记录键随路径、大小或版本变化，配额统计只累加记录大小', () => {
  const base = cloudLibraryRecordKey('/workspace/报告.pdf', 1024, 'v1');
  assert.match(base, /^[a-f0-9]{64}$/u);
  assert.equal(base, cloudLibraryRecordKey('/workspace/报告.pdf', 1024, 'v1'));
  assert.notEqual(base, cloudLibraryRecordKey('/workspace/报告.pdf', 1024, 'v2'));
  assert.notEqual(base, cloudLibraryRecordKey('/workspace/报告.pdf', 2048, 'v1'));
  const record = (size) => ({ name: 'a', absolutePath: '/a', size, version: 'v', sha256: 'a'.repeat(64), fileId: 'f', uploadedAt: new Date().toISOString(), already: false });
  assert.equal(cloudLibraryUsedBytes({ schemaVersion: 1, organizationId: 'o', principalId: 'p', records: { a: record(100), b: record(200) } }), 300);
});

test('配额常量与 MIME 映射符合一期口径', () => {
  assert.equal(CLOUD_LIBRARY_LIMITS.singleFileBytes, 200 * 1024 * 1024);
  assert.equal(CLOUD_LIBRARY_LIMITS.userTotalBytes, 1024 * 1024 * 1024);
  assert.equal(cloudMediaType('说明.MD'), 'text/markdown');
  assert.equal(cloudMediaType('未知.bin'), 'application/octet-stream');
});

test('云端预览上限与错误文案明确', () => {
  assert.equal(CLOUD_PREVIEW_BYTES, 50 * 1024 * 1024);
  assert.deepEqual(mapCloudError(new Error('cloud/preview-too-large')), {
    code: 'cloud/preview-too-large',
    message: '文件超过 50MB，暂不支持在线预览，请下载后查看。',
  });
  assert.equal(mapCloudError(new Error('cloud/resource-not-found')).code, 'cloud/resource-not-found');
});

test('后台错误映射：未连接与后台原文文案保持明确', () => {
  const unavailable = Object.assign(new Error('ignored'), { code: 'backend/unavailable' });
  assert.equal(mapCloudError(unavailable).code, 'cloud/backend-unavailable');
  const rejected = Object.assign(new Error('文件超过云端配额。'), { code: 'backend/rejected' });
  assert.deepEqual(mapCloudError(rejected), { code: 'cloud/backend-rejected', message: '文件超过云端配额。' });
  assert.equal(mapCloudError(new Error('cloud/file-changed')).code, 'cloud/file-changed');
  assert.equal(mapCloudError(new Error('boom')).code, 'cloud/internal');
  assert.equal(isCloudDisconnected(Object.assign(new Error('x'), { code: 'backend/unreachable' })), true);
  assert.equal(isCloudDisconnected(Object.assign(new Error('x'), { code: 'backend/unavailable' })), true);
  assert.equal(isCloudDisconnected(Object.assign(new Error('文件不存在'), { code: 'backend/rejected' })), false);
});

test('云端文件来源归一化：只有 chat 标记为对话上传，其余回到 library', () => {
  assert.equal(normalizeResourceSource('chat'), 'chat');
  assert.equal(normalizeResourceSource(' CHAT '), 'chat');
  assert.equal(normalizeResourceSource('library'), 'library');
  assert.equal(normalizeResourceSource(undefined), 'library');
  assert.equal(normalizeResourceSourceFilter('all'), 'all');
  assert.equal(normalizeResourceSourceFilter('chat'), 'chat');
  assert.equal(normalizeResourceSourceFilter(''), 'library');
});

test('排序字段与方向归一化：只认 fileSize/createTime 与 asc/desc', () => {
  assert.equal(normalizeResourceSortField('fileSize'), 'fileSize');
  assert.equal(normalizeResourceSortField('FILESIZE'), 'fileSize');
  assert.equal(normalizeResourceSortField('createTime'), 'createTime');
  assert.equal(normalizeResourceSortField('name'), undefined);
  assert.equal(normalizeResourceSortField(undefined), undefined);
  assert.equal(normalizeResourceSortOrder('asc'), 'asc');
  assert.equal(normalizeResourceSortOrder(' DESC '), 'desc');
  assert.equal(normalizeResourceSortOrder('up'), undefined);
});

test('手动上传走独立 Host 路由，请求体为文件原始字节', () => {
  assert.equal(CLOUD_LIBRARY_UPLOAD_PATH, '/api/workdsh-cloud-library/upload');
});

test('云端列表响应兼容数组与包裹结构，缺字段的记录被丢弃', () => {
  const rows = [
    { fileId: 'f1', name: '报告.pdf', size: '2048', mimeType: 'application/pdf', uploadedAt: '2026-12-01T10:00:00.000Z', source: 'chat' },
    { id: 'f2', fileName: '说明.md', size: 12 },
    { name: '没有编号.md' },
  ];
  assert.deepEqual(parseCloudResourcePage(rows), {
    items: [
      { fileId: 'f1', name: '报告.pdf', size: 2048, mimeType: 'application/pdf', uploadedAt: '2026-12-01T10:00:00.000Z', source: 'chat' },
      { fileId: 'f2', name: '说明.md', size: 12, mimeType: 'application/octet-stream', uploadedAt: '', source: 'library' },
    ],
    total: 2,
  });
  assert.deepEqual(parseCloudResourcePage({ items: [], total: 37 }), { items: [], total: 37 });
  assert.deepEqual(parseCloudResourcePage('bad'), { items: [], total: 0 });
});

test('云端配额与下载地址只接受合法数值与 http/https 地址', () => {
  assert.deepEqual(parseCloudResourceQuota({ limitBytes: 1024, usedBytes: '512' }), { limitBytes: 1024, usedBytes: 512 });
  assert.deepEqual(parseCloudResourceQuota({ totalBytes: 2048, used: 100 }), { limitBytes: 2048, usedBytes: 100 });
  assert.deepEqual(parseCloudResourceQuota({}), {});
  assert.equal(parseCloudResourceUrl({ url: 'https://minio.local/signed?token=a' }), 'https://minio.local/signed?token=a');
  assert.equal(parseCloudResourceUrl('http://127.0.0.1:9000/f'), 'http://127.0.0.1:9000/f');
  assert.equal(parseCloudResourceUrl({ url: 'javascript:alert(1)' }), undefined);
  assert.equal(parseCloudResourceUrl('ftp://minio.local/f'), undefined);
  assert.equal(parseCloudResourceUrl(undefined), undefined);
  assert.equal(CLOUD_LIBRARY_DEFAULT_PATHS.upload, '/resourceLibrary/aiClientResourceLibrary/client/upload');
  assert.equal(CLOUD_RESOURCE_DEFAULT_PATHS.list, '/resourceLibrary/aiClientResourceLibrary/client/page');
  assert.equal(CLOUD_RESOURCE_DEFAULT_PATHS.rename, '/resourceLibrary/aiClientResourceLibrary/client/rename');
  assert.equal(CLOUD_RESOURCE_DEFAULT_PATHS.quota, '/resourceLibrary/aiClientResourceLibrary/client/quota');
  assert.equal(CLOUD_RESOURCE_DEFAULT_PATHS.check, '/resourceLibrary/aiClientResourceLibrary/client/check');
  assert.equal(CLOUD_RESOURCE_DEFAULT_PATHS.batchDelete, '/resourceLibrary/aiClientResourceLibrary/client/batchDelete');
});

test('批量校验只在后台明确缺失时回落，批量删除解析成功与失败明细', () => {
  assert.deepEqual(parseCloudResourceCheck(['a', 'b'], ['a', 'b', 'c']), { missing: ['c'] });
  assert.deepEqual(parseCloudResourceCheck([{ fileId: 'a', exists: true }, { fileId: 'b', exists: false }], ['a', 'b']), { missing: ['b'] });
  assert.deepEqual(parseCloudResourceCheck({ missingIds: ['c'] }, ['a', 'c']), { missing: ['c'] });
  assert.deepEqual(parseCloudResourceCheck({ existingIds: ['a'] }, ['a', 'c']), { missing: ['c'] });
  assert.deepEqual(parseCloudResourceCheck({ unexpected: 1 }, ['a']), { missing: [] });
  assert.deepEqual(parseCloudResourceBatchDelete({ deleted: 2 }, ['a', 'b']), { deleted: 2, failed: [] });
  assert.deepEqual(parseCloudResourceBatchDelete({ failures: [{ fileId: 'b', message: '无权限' }] }, ['a', 'b']), { deleted: 1, failed: [{ fileId: 'b', message: '无权限' }] });
  assert.deepEqual(parseCloudResourceBatchDelete(['a'], ['a', 'b']), { deleted: 1, failed: [{ fileId: 'b', message: '删除失败。' }] });
});
