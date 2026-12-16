import test from 'node:test'
import assert from 'node:assert/strict'
import {
  parseUploadResult, parseDownloadResult, ProfileSyncRequestError,
} from '../dist/contract.js'

test('parseUploadResult reads the already-unwrapped result', () => {
  const ok = parseUploadResult({ sha256: 'abc', updatedAt: '2026-01-01', already: true })
  assert.deepEqual(ok, { sha256: 'abc', updatedAt: '2026-01-01', already: true })
  assert.equal(parseUploadResult({ sha256: 'abc', updatedAt: 't' }).already, false)
  assert.throws(() => parseUploadResult({ sha256: 'abc' }), e =>
    e instanceof ProfileSyncRequestError && e.code === 'profile-sync/response-invalid')
})

test('null result means cloud has no profile (not-found)', () => {
  for (const value of [null, undefined]) {
    assert.throws(() => parseDownloadResult(value), e =>
      e instanceof ProfileSyncRequestError && e.code === 'profile-sync/not-found')
  }
})

test('parseDownloadResult validates the already-unwrapped result', () => {
  const ok = parseDownloadResult({ content: 'hello', sha256: 's', updatedAt: 't' })
  assert.equal(ok.content, 'hello')
  for (const value of [{ content: '', sha256: 's', updatedAt: 't' }, {}, { content: 123, sha256: 's', updatedAt: 't' }]) {
    assert.throws(() => parseDownloadResult(value), e =>
      e instanceof ProfileSyncRequestError && e.code === 'profile-sync/response-invalid')
  }
})
