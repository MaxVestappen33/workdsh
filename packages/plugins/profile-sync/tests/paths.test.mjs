import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  resolveRuntimePaths, sha256, normalizeContent, userMarkdownToEntries, projectUserMarkdown,
  readMemories, applyDownloadedProfile,
} from '../dist/paths.js'
import { ENTRY_DELIMITER } from '../dist/constants.js'

test('resolveRuntimePaths honors explicit dataDir and MNEMON_DATA_DIR', () => {
  const a = resolveRuntimePaths({ dataDir: '/custom/mnemon', env: {} })
  assert.equal(a.userMd, join('/custom/mnemon', 'runtime', 'USER.md'))
  const b = resolveRuntimePaths({ env: { MNEMON_DATA_DIR: '/tmp/mnemon' } })
  assert.ok(b.userMd.endsWith(join('runtime', 'USER.md')))
  const c = resolveRuntimePaths({ userMdPath: '/x/y/USER.md', dataDir: '/ignored', env: {} })
  assert.equal(c.memories, join(dirname(c.userMd), 'memories.json'))
})

test('sha256 is stable over UTF-8 bytes', () => {
  assert.equal(sha256(Buffer.from('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
})

test('normalizeContent collapses whitespace and rejects reserved delimiter', () => {
  assert.equal(normalizeContent('  hello   world \n'), 'hello world')
  assert.equal(normalizeContent('a § b'), undefined)
  assert.equal(normalizeContent('   '), undefined)
})

test('USER.md <-> entries round-trip preserves user contents', () => {
  const md = `喜欢番茄钟${ENTRY_DELIMITER}坐标在杭州${ENTRY_DELIMITER}偏好简洁回答\n`
  const entries = userMarkdownToEntries(md, new Date('2026-01-01T00:00:00.000Z'))
  assert.equal(entries.length, 3)
  assert.equal(entries[0].target, 'user')
  assert.equal(entries[0].importance, 'normal')
  assert.equal(projectUserMarkdown(entries), md)
  assert.equal(userMarkdownToEntries('', new Date()), undefined)
})

test('applyDownloadedProfile replaces user entries, keeps memory entries', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'profile-sync-'))
  const runtimeDir = join(dir, 'runtime')
  await mkdir(runtimeDir, { recursive: true })
  const memories = join(runtimeDir, 'memories.json')
  const userMd = join(runtimeDir, 'USER.md')
  await writeFile(memories, JSON.stringify({ version: 1, entries: [
    { content: 'old user fact', created_at: 't', updated_at: 't', target: 'user', importance: 'normal' },
    { content: 'keep me', created_at: 't', updated_at: 't', target: 'memory', importance: 'critical' },
  ] }, null, 2))
  await writeFile(userMd, 'old user fact\n')

  const paths = { dataDir: dir, userMd, memories }
  const result = await applyDownloadedProfile(paths, `new user fact${ENTRY_DELIMITER}second fact\n`, new Date('2026-02-01T00:00:00.000Z'))
  assert.ok(result)
  assert.equal(result.entries, 2)

  const after = await readMemories(memories)
  assert.equal(after.entries.length, 3)
  assert.deepEqual(after.entries.filter(e => e.target === 'user').map(e => e.content), ['new user fact', 'second fact'])
  assert.equal(after.entries.filter(e => e.target === 'memory')[0].content, 'keep me')

  const rendered = await readFile(userMd, 'utf8')
  assert.equal(rendered, `new user fact${ENTRY_DELIMITER}second fact\n`)
  assert.equal(sha256(Buffer.from(rendered)), result.sha256)
})

test('applyDownloadedProfile refuses empty markdown', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'profile-sync-'))
  const userMd = join(dir, 'USER.md')
  const memories = join(dir, 'memories.json')
  const result = await applyDownloadedProfile({ dataDir: dir, userMd, memories }, '  \n', new Date())
  assert.equal(result, undefined)
})
