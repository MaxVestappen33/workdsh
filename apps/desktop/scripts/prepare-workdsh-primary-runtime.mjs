#!/usr/bin/env node

import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, readlinkSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { copyOfficialRuntime, prepareOfficialRelease } from './official-desktop-release.mjs'
import { DSH_VERSION, OFFICIAL_PNPM_VERSION } from './runtime-version.mjs'
import { ensureNativeWorkbenchFrame, verifyNativeWorkbenchFrame } from '../../../scripts/native-workbench-frame-patch.mjs'
import { isDerivedTarget, verifyRuntimeProvenance } from './official-runtime-provenance.mjs'
import { prepareDerivedRuntime } from './derived-linux-runtime.mjs'
import { packagedTarget } from './runtime-architecture.mjs'
import { prepareBundledNodeNativeRuntime } from './bundled-node-native-runtime.mjs'
import { writeBundledSkillManifests } from '../../../scripts/write-bundled-skill-manifests.mjs'

const desktopRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const target = packagedTarget()
if (target === undefined || !['win-x64', 'mac-arm64', 'mac-x64', 'linux-arm64', 'linux-x64'].includes(target)) {
  throw new Error(`Unsupported WorkDSH primary runtime target: ${target ?? process.platform}`)
}
const output = join(desktopRoot, 'build', 'workdsh-runtime')
const profile = join(output, 'profiles', 'workdsh')
const profileMarker = join(profile, '.workdsh-desktop-release.json')
if (!existsSync(profileMarker) || JSON.parse(readFileSync(profileMarker, 'utf8')).harness !== DSH_VERSION) {
  throw new Error('Prepare and verify the target WorkDSH Profile before its primary runtime')
}
// The only authorized official-file adaptation: the exact two outer-frame
// seams. Replace the Profile's directory entry, never a shared pnpm hardlink.
await ensureNativeWorkbenchFrame(profile)
await verifyNativeWorkbenchFrame(profile)
/**
 * 已落盘的载荷来自同一份校验锁定的官方产物时无需反复拷贝：primary-runtime 与
 * office-skills 合计约 1 GB / 1 万个文件，重复拷贝会让每次 yarn dev 多等数十秒。
 * 逐项比对相对路径与大小（软链比目标）一致时直接复用；任何差异都退回完整拷贝，
 * 其后的完整性、版本与 pnpm 校验照常执行。
 */
const payloadNames = ['primary-runtime', 'office-skills']
function fingerprintPayload(root) {
  const digest = createHash('sha256')
  const walk = (directory, prefix) => {
    const entries = readdirSync(directory, { withFileTypes: true }).sort((left, right) => (left.name < right.name ? -1 : 1))
    for (const entry of entries) {
      const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`
      const absolute = join(directory, entry.name)
      if (entry.isDirectory()) {
        digest.update(`directory ${relative}\n`)
        walk(absolute, relative)
      } else if (entry.isSymbolicLink()) {
        digest.update(`link ${relative} ${readlinkSync(absolute)}\n`)
      } else if (entry.isFile()) {
        // 内置技能清单是装配层新增的文件，不参与「载荷是否变化」的比对，
        // 否则每次准备运行时都会判定不一致并重新拷贝约 1 GB 的 office-skills。
        if (entry.name === '.workdsh-install.json') continue
        digest.update(`file ${relative} ${statSync(absolute).size}\n`)
      }
    }
  }
  walk(root, '')
  return digest.digest('hex')
}
const released = isDerivedTarget(target)
  ? await prepareDerivedRuntime(desktopRoot, target)
  : await prepareOfficialRelease(desktopRoot, target)
const materialized = payloadNames.every(name => {
  const destination = join(output, name)
  return existsSync(destination) && fingerprintPayload(destination) === fingerprintPayload(join(released, 'runtime', name))
})
if (materialized) {
  console.log(`Reused unchanged official DeepSeek Harness ${target} primary runtime payload at ${output}`)
} else {
  for (const name of payloadNames) copyOfficialRuntime(join(released, 'runtime', name), join(output, name))
}
const manifestPath = join(output, 'primary-runtime', 'runtime.json')
if (!existsSync(manifestPath) || !existsSync(join(output, 'office-skills'))) {
  throw new Error('Official primary runtime payload is incomplete')
}
// 官方 office-skills 的 7 个技能由装配层在产物副本里写内置清单；
// 官方源码树与归档本身保持原样，运行时只读清单即可认出 builtin。
// 验签模式过渡期默认 warn（签名导出尚未齐备）；`packages/plugins/skills/builtin-signatures`
// 补齐后把默认值改成 strict，或用 WORKDSH_BUILTIN_SIGNATURE_MODE=strict 显式打开。
const bundled = await writeBundledSkillManifests([join(output, 'office-skills')], {
  mode: process.env.WORKDSH_BUILTIN_SIGNATURE_MODE ?? 'warn',
})
if (!bundled[0] || bundled[0].skills === 0) throw new Error('Official office-skills payload must expose skill directories')
const missingManifest = readdirSync(join(output, 'office-skills'), { withFileTypes: true })
  .filter(entry => entry.isDirectory() && existsSync(join(output, 'office-skills', entry.name, 'SKILL.md')))
  .filter(entry => !existsSync(join(output, 'office-skills', entry.name, '.workdsh-install.json')))
if (missingManifest.length) throw new Error(`Bundled office skills missing install manifest: ${missingManifest.map(entry => entry.name).join(', ')}`)
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
verifyRuntimeProvenance(join(output,'primary-runtime'),target)
const runtimePnpm = join(output, 'primary-runtime', 'dependencies', 'pnpm', 'bin', 'pnpm.cjs')
if (manifest.pnpm !== OFFICIAL_PNPM_VERSION || !existsSync(runtimePnpm)) throw new Error('Official primary runtime must carry the locked official pnpm JavaScript CLI')
const packagePath = join(profile, 'package.json')
if (!existsSync(packagePath)) throw new Error('WorkDSH release profile must be prepared first')
const profilePackage = JSON.parse(readFileSync(packagePath, 'utf8'))
const packages = [
  '@deepseek-ai/dsh-tool-workspace-dependencies',
  '@deepseek-ai/dsh-skill-office',
]
if (packages.some(name => profilePackage.dependencies?.[name] !== DSH_VERSION
  || !existsSync(join(profile, 'node_modules', name, 'package.json'))
  || JSON.parse(readFileSync(join(profile, 'node_modules', name, 'package.json'), 'utf8')).version !== DSH_VERSION)) {
  throw new Error('Prepare the complete official Office/workspace dependency graph before its primary runtime; primary preparation must not change the installation manifest')
}
const patch = `# Official DeepSeek Harness Desktop workspace dependencies and Office skills.\n- insert:\n    - id: workspace-dependencies\n      name: '@deepseek-ai/dsh-tool-workspace-dependencies'\n      config:\n        source: !!js "process.env.DSH_BUNDLED_PRIMARY_RUNTIME"\n        root: !!js "process.getBuiltinModule('node:path').join(process.env.DSH_HOME, 'dsh-runtimes', 'dsh-primary-runtime')"\n    - id: skill-office\n      name: '@deepseek-ai/dsh-skill-office'\n      config:\n        assetRoot: !!js "process.getBuiltinModule('node:path').join(process.env.DSH_BUNDLED_PRIMARY_RUNTIME, '..', 'office-skills')"\n        node: !!js "process.getBuiltinModule('node:path').join(process.env.DSH_BUNDLED_PRIMARY_RUNTIME, 'dependencies', 'node', 'bin', process.platform === 'win32' ? 'node.exe' : 'node')"\n`
const patchPath = join(profile, 'cordis.patch.yml')
const currentPatch = existsSync(patchPath) ? readFileSync(patchPath, 'utf8') : ''
const previousOfficial = currentPatch.indexOf('# Official DeepSeek Harness Desktop workspace dependencies and Office skills.')
const workdshPatch = previousOfficial === -1 ? currentPatch : currentPatch.slice(0, previousOfficial)
writeFileSync(patchPath, (workdshPatch.trim() === '[]' ? '' : workdshPatch) + patch)
const targetPlatform = target.startsWith('win-') ? 'win32' : target.startsWith('mac-') ? 'darwin' : 'linux'
const hostPlatformPrefix = process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'win' : process.platform === 'linux' ? 'linux' : undefined
const runsOnThisHost = hostPlatformPrefix !== undefined && target.startsWith(`${hostPlatformPrefix}-`)
prepareBundledNodeNativeRuntime(output, {
  platform: targetPlatform,
  hostArch: process.arch,
  targetArch: target.split('-')[1],
  label: 'Prepared',
  verifyNative: runsOnThisHost,
})
console.log(`Prepared official DeepSeek Harness ${target} primary runtime at ${output}`)
