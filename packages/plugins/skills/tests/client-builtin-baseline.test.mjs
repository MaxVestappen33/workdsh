import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Context } from '@deepseek-ai/cordis';
import { generateClientSkillsBaseline } from '../../../../scripts/generate-client-skills-baseline.mjs';
import { SkillManager } from '../dist/services/manager.js';

const DEMO_DOC = '---\nname: demo-skill\ndescription: demo skill\n---\n';
const CUA_DOC = '# computer-use\n\noriginal rules\n';

async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'workdsh-client-baseline-'));
  const profileRoot = join(root, 'profile');
  const skillDir = join(profileRoot, 'node_modules/workdsh-plugin-demo/resources/skills/demo-skill');
  const cuaFile = join(profileRoot, 'node_modules/@deepseek-ai/dsh-cua/assets/computer-use.md');
  await mkdir(join(skillDir, 'references'), { recursive: true });
  await mkdir(join(profileRoot, 'node_modules/@deepseek-ai/dsh-cua/assets'), { recursive: true });
  await writeFile(join(skillDir, 'SKILL.md'), DEMO_DOC);
  await writeFile(join(skillDir, 'references/guide.md'), 'guide\n');
  await writeFile(cuaFile, CUA_DOC);
  await generateClientSkillsBaseline(profileRoot);

  const definitions = new Map([
    ['demo-skill', {
      name: 'demo-skill', description: 'demo skill', source: 'bundled',
      invocation: { modelInvocable: true },
      resourceBase: { kind: 'directory', path: skillDir },
    }],
    ['computer-use', {
      name: 'computer-use', description: 'cua', source: 'runtime',
      invocation: { modelInvocable: true },
      content: CUA_DOC.trimEnd(),
    }],
  ]);
  const ctx = new Context();
  ctx.skills = {
    get: async name => definitions.get(name),
    list: async () => [...definitions.values()].map(item => ({
      name: item.name, description: item.description, source: item.source,
      invocation: item.invocation,
      ...(item.path ? { path: item.path } : {}),
    })),
  };
  const agentsHome = join(root, 'agents');
  const manager = new SkillManager(ctx, {
    dshHome: join(root, 'dsh'), agentsHome, profileRoot,
    clientSkillsBaselinePath: join(profileRoot, 'workdsh-client-skills.json'),
    clientSkillsPristineRoot: join(profileRoot, 'workdsh-client-skills-pristine'),
  });
  return { root, profileRoot, skillDir, cuaFile, definitions, ctx, agentsHome, manager };
}

test('客户端内置与运行时技能按基线校验，修改后不可用并可恢复原状', async () => {
  const { root, profileRoot, skillDir, cuaFile, definitions, manager } = await setup();
  try {
    // 初始状态：随包技能与运行时技能都识别为客户端内置且完整。
    const clean = await manager.list();
    for (const name of ['demo-skill', 'computer-use']) {
      const row = clean.find(item => item.name === name);
      assert.equal(row?.clientBuiltin, true, `${name} should be client builtin`);
      assert.equal(row?.integrityState, undefined, `${name} should be intact`);
    }
    assert.equal((await manager.installManifest('computer-use'))?.source, 'builtin');
    assert.deepEqual(await manager.verifyInstalledDigests('computer-use'), { ok: true });

    // 修改随包技能文件 + 运行时技能文件（并模拟启动时已加载被改内容）。
    await writeFile(join(skillDir, 'SKILL.md'), DEMO_DOC.replace('demo skill', 'tampered'));
    await writeFile(cuaFile, `${CUA_DOC}\ntampered\n`);
    definitions.get('computer-use').content = `${CUA_DOC}\ntampered`.trimEnd();

    const tampered = await manager.list();
    for (const name of ['demo-skill', 'computer-use']) {
      const row = tampered.find(item => item.name === name);
      assert.equal(row?.integrityState, 'modified', `${name} should be marked modified`);
      assert.match(row?.integrityReason ?? '', /恢复原状/u);
    }
    assert.equal((await manager.verifyInstalledDigests('demo-skill')).reason, 'digest-mismatch');
    assert.equal((await manager.verifyInstalledDigests('computer-use')).reason, 'digest-mismatch');

    // 恢复随包技能：文件回到原始副本，完整性立即恢复。
    await manager.restoreClientBuiltin('demo-skill');
    assert.equal(await readFile(join(skillDir, 'SKILL.md'), 'utf8'), DEMO_DOC);
    const restoredDemo = (await manager.list()).find(item => item.name === 'demo-skill');
    assert.equal(restoredDemo?.integrityState, undefined);

    // 恢复运行时技能文件；内存仍缓存旧内容时提示需要重启，重启后恢复可用。
    const receipt = await manager.restoreClientBuiltin('computer-use');
    assert.equal(receipt.restartRequired, true);
    assert.equal(await readFile(cuaFile, 'utf8'), CUA_DOC);
    assert.equal((await manager.list()).find(item => item.name === 'computer-use')?.integrityState, 'modified');
    definitions.get('computer-use').content = CUA_DOC.trimEnd();
    assert.equal((await manager.list()).find(item => item.name === 'computer-use')?.integrityState, undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('用户数据目录里的同名副本被修改时同样不可用，恢复原状写回原始副本', async () => {
  const { root, skillDir, agentsHome, manager } = await setup();
  try {
    const shadow = join(agentsHome, 'skills', 'demo-skill');
    await mkdir(shadow, { recursive: true });
    await writeFile(join(shadow, 'SKILL.md'), DEMO_DOC.replace('demo skill', 'user edited'));

    const tampered = (await manager.list()).find(item => item.name === 'demo-skill');
    assert.equal(tampered?.clientBuiltin, true);
    assert.equal(tampered?.integrityState, 'modified');
    assert.equal(tampered?.authState, undefined);

    await manager.restoreClientBuiltin('demo-skill');
    assert.equal(await readFile(join(shadow, 'SKILL.md'), 'utf8'), DEMO_DOC);
    assert.equal((await stat(join(shadow, 'references/guide.md'))).isFile(), true);
    assert.equal((await manager.list()).find(item => item.name === 'demo-skill')?.integrityState, undefined);
    // 随包原始副本没有被删除。
    assert.equal(await readFile(join(skillDir, 'SKILL.md'), 'utf8'), DEMO_DOC);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('非客户端内置技能不能调用恢复原状', async () => {
  const { root, manager } = await setup();
  try {
    await assert.rejects(manager.restoreClientBuiltin('user-custom'), /skill\/not-client-builtin/u);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
