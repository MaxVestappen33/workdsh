#!/usr/bin/env node
/**
 * 生成客户端自带技能基线（随包文件技能 + 官方运行时技能）。
 *
 * 输出到 profile 根目录：
 * - workdsh-client-skills.json：技能文件摘要基线；
 * - workdsh-client-skills-pristine/：恢复原状用的原始副本。
 *
 * 基线随客户端构建产物一起发布，不依赖技能市场或后台签名导出；
 * 技能升级/新增后重新构建会自动刷新，不需要人工维护技能市场。
 */
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const BASELINE_FILE = 'workdsh-client-skills.json';
const PRISTINE_DIR = 'workdsh-client-skills-pristine';
const IGNORED_NAMES = new Set([
  '.workdsh-install.json',
  '.workdsh-asset-signature.json',
  '.DS_Store',
  'Thumbs.db',
]);
const RUNTIME_SKILL_FILES = [
  {
    name: 'computer-use',
    target: 'node_modules/@deepseek-ai/dsh-cua/assets/computer-use.md',
    contentDigest: true,
  },
  {
    name: 'official-plugins',
    target: 'node_modules/@deepseek-ai/dsh-plugin-recommendations/skills/official-plugins.md',
  },
  {
    name: 'personalized-pages',
    target: 'node_modules/@deepseek-ai/dsh-creation-recommendations/skills/personalized-pages.md',
  },
  {
    name: 'dsh-market-install-card',
    target: 'node_modules/dshmarket/lib/action-cards.js',
  },
];

const sha256 = value => createHash('sha256').update(value).digest('hex');
const posix = value => value.split(sep).join('/');

function digestOfFiles(files) {
  const hash = createHash('sha256');
  for (const file of [...files].sort((a, b) => a.path.localeCompare(b.path))) {
    hash.update(`${file.path}\0${file.size}\0${file.sha256}\n`);
  }
  return hash.digest('hex');
}

async function snapshotDirectory(directory, root = directory, rows = []) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (IGNORED_NAMES.has(entry.name) || entry.isSymbolicLink()) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      await snapshotDirectory(path, root, rows);
    } else if (entry.isFile()) {
      const info = await stat(path);
      rows.push({
        path: posix(relative(root, path)),
        size: info.size,
        sha256: sha256(await readFile(path)),
      });
    }
  }
  return rows.sort((a, b) => a.path.localeCompare(b.path));
}

async function snapshotFile(file) {
  const info = await stat(file);
  return [{
    path: basename(file),
    size: info.size,
    sha256: sha256(await readFile(file)),
  }];
}

function skillNameFromDocument(document, fallback) {
  const match = /^---\s*\r?\n([\s\S]*?)\r?\n---/u.exec(document);
  if (match) {
    const line = /^name:\s*["']?([^"'\r\n#]+)["']?\s*$/mu.exec(match[1]);
    if (line?.[1]?.trim()) return line[1].trim();
  }
  return fallback;
}

async function directorySkillName(directory) {
  try {
    const document = await readFile(join(directory, 'SKILL.md'), 'utf8');
    return skillNameFromDocument(document, basename(directory));
  } catch {
    return basename(directory);
  }
}

async function findSkillDirectories(root, depth = 0, rows = []) {
  if (depth > 6) return rows;
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch {
    return rows;
  }
  if (entries.some(entry => entry.isFile() && entry.name === 'SKILL.md')) {
    rows.push(root);
    return rows;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || entry.name === 'node_modules' || entry.name === '.git') continue;
    await findSkillDirectories(join(root, entry.name), depth + 1, rows);
  }
  return rows;
}

async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

export async function generateClientSkillsBaseline(profileRoot) {
  const root = resolve(profileRoot);
  const nodeModules = join(root, 'node_modules');
  if (!(await exists(nodeModules))) {
    throw new Error(`client-skills baseline: node_modules not found under ${root}`);
  }
  const pristineRoot = join(root, PRISTINE_DIR);
  await rm(pristineRoot, { recursive: true, force: true });
  await mkdir(pristineRoot, { recursive: true });

  /** @type {Map<string, {name:string,source:'bundled'|'runtime',directory:boolean,target:string,backup:string,files:any[],digest:string,contentDigest?:string}>} */
  const entries = new Map();
  const addDirectory = async (directory, source) => {
    const name = await directorySkillName(directory);
    const key = name.trim().toLowerCase();
    if (entries.has(key)) {
      console.warn(`[client-skills] duplicate skill "${name}" ignored: ${posix(relative(root, directory))}`);
      return;
    }
    const files = await snapshotDirectory(directory);
    if (!files.length) return;
    await cp(directory, join(pristineRoot, name), { recursive: true });
    entries.set(key, {
      name,
      source,
      directory: true,
      target: posix(relative(root, directory)),
      backup: `${PRISTINE_DIR}/${name}`,
      files,
      digest: digestOfFiles(files),
    });
  };
  const addFile = async (name, target, options = {}) => {
    const file = join(root, target);
    if (!(await exists(file))) return;
    const key = name.trim().toLowerCase();
    if (entries.has(key)) return;
    const files = await snapshotFile(file);
    const backupDir = join(pristineRoot, name);
    await mkdir(backupDir, { recursive: true });
    await cp(file, join(backupDir, basename(file)));
    const entry = {
      name,
      source: 'runtime',
      directory: false,
      target: posix(target),
      backup: `${PRISTINE_DIR}/${name}`,
      files,
      digest: digestOfFiles(files),
    };
    if (options.contentDigest) {
      entry.contentDigest = sha256((await readFile(file, 'utf8')).trimEnd());
    }
    entries.set(key, entry);
  };

  // WorkDSH 产品插件自带的技能目录。
  for (const name of await readdir(nodeModules)) {
    if (!name.startsWith('workdsh-')) continue;
    const packageRoot = join(nodeModules, name);
    for (const base of ['resources/skills', 'skills']) {
      const skillsRoot = join(packageRoot, base);
      if (!(await exists(skillsRoot))) continue;
      for (const skill of await readdir(skillsRoot, { withFileTypes: true })) {
        if (!skill.isDirectory()) continue;
        const directory = join(skillsRoot, skill.name);
        if (await exists(join(directory, 'SKILL.md'))) await addDirectory(directory, 'bundled');
      }
    }
  }

  // 官方 @deepseek-ai 包里的文件形态技能（office、dsh-doc、dsh-upgrade-plugin 等）。
  const scopeRoot = join(nodeModules, '@deepseek-ai');
  if (await exists(scopeRoot)) {
    for (const name of await readdir(scopeRoot)) {
      const packageRoot = join(scopeRoot, name);
      if (!(await exists(packageRoot))) continue;
      for (const directory of await findSkillDirectories(packageRoot)) {
        await addDirectory(directory, 'bundled');
      }
    }
  }

  // 官方运行时注册的技能对应的文件（computer-use 等）。
  for (const item of RUNTIME_SKILL_FILES) {
    await addFile(item.name, item.target, { contentDigest: item.contentDigest === true });
  }

  const baseline = {
    schema: 1,
    generatedAt: new Date().toISOString(),
    skills: [...entries.values()].sort((a, b) => a.name.localeCompare(b.name)),
  };
  const baselinePath = join(root, BASELINE_FILE);
  await writeFile(baselinePath, `${JSON.stringify(baseline, null, 2)}\n`, 'utf8');
  return { baselinePath, pristineRoot, skills: baseline.skills.length };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const target = process.argv[2] ?? join(process.cwd(), 'apps/desktop/build/workdsh-runtime/profiles/workdsh');
  const result = await generateClientSkillsBaseline(target);
  console.log(`[client-skills] baseline generated: ${result.skills} skills -> ${result.baselinePath}`);
}
