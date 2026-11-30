import { readFile, writeFile, rename, rm, stat } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const spec = JSON.parse(await readFile(new URL('./mnemon-skill-market-patch.json', import.meta.url), 'utf8'))
const hash = value => createHash('sha256').update(value).digest('hex')
const patchedTabs = 'let Et=[`skills`,`evolution`,`evals`,`trash`]'
const marketEntry = 'navigate({tab:`market`})'

export function patchMnemonSkillMarket(source) {
  const digest = hash(source)
  if (digest === spec.patchedSha256) return source
  if (digest !== spec.originalSha256) throw Error('Mnemon skill market: unsupported runtime bytes; refusing to patch.')
  let output = source
  for (const [before, after] of spec.replacements) {
    if (output.split(before).length !== 2) throw Error('Mnemon skill market patch anchor mismatch')
    output = output.replace(before, after)
  }
  if (hash(output) !== spec.patchedSha256) throw Error('Mnemon skill market patch result mismatch')
  return output
}

// Replace this installation's directory entry, never mutate a pnpm hardlink
// in place (which could otherwise change a different Profile or the store).
async function replaceRuntimeFile(target, expected, next) {
  const temporary = `${target}.workdsh-mnemon-${randomUUID()}`
  const mode = (await stat(target)).mode & 0o777
  try {
    await writeFile(temporary, next, { flag: 'wx', mode })
    if (hash(await readFile(target, 'utf8')) !== hash(expected)) throw Error('Mnemon skill market target changed during update')
    await rename(temporary, target)
  } finally {
    await rm(temporary, { force: true })
  }
}

async function installedTarget(profile) {
  const require = createRequire(join(resolve(profile), 'package.json'))
  const path = require.resolve(`${spec.package}/package.json`)
  const manifest = JSON.parse(await readFile(path, 'utf8'))
  if (manifest.version !== spec.version) throw Error('Mnemon skill market: runtime version mismatch')
  return join(dirname(path), spec.file)
}

export async function ensureMnemonSkillMarket(profile) {
  const target = await installedTarget(profile)
  const source = await readFile(target, 'utf8')
  const patched = patchMnemonSkillMarket(source)
  if (patched !== source) await replaceRuntimeFile(target, source, patched)
}

/** Read the installed artifact, rather than trusting a preparation receipt. */
export async function verifyMnemonSkillMarket(profile) {
  const target = await installedTarget(profile)
  const source = await readFile(target, 'utf8')
  const digest = hash(source)
  if (digest !== spec.patchedSha256) {
    throw Error(digest === spec.originalSha256
      ? 'Mnemon skill market: authorized patch is missing from the packaged runtime'
      : 'Mnemon skill market: unsupported packaged runtime bytes')
  }
  if (!source.includes(patchedTabs) || source.includes(marketEntry)) {
    throw Error('Mnemon skill market: patched runtime still exposes the market entry')
  }
  return { package: spec.package, version: spec.version, file: spec.file, sha256: digest }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!process.argv[2]) throw Error('Profile path required')
  await ensureMnemonSkillMarket(process.argv[2])
  console.log(JSON.stringify(await verifyMnemonSkillMarket(process.argv[2])))
}
