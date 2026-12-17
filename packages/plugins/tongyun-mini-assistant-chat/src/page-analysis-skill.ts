/**
 * 页面分析面板的内置技能：提示词正文只维护在随包资源 `resources/skills/workdsh-page-analysis/SKILL.md`，
 * 本模块只负责加载与校验，避免出现第二份副本。URL 相对于模块解析，src/ 与 dist/ 都可读取随包资源。
 */
import { readFileSync } from 'node:fs';

const skillUrl = new URL('../resources/skills/workdsh-page-analysis/SKILL.md', import.meta.url);

function requiredField(frontmatter: string, key: string): string {
  const match = frontmatter.match(new RegExp(`^${key}:\\s*(.+)$`, 'm'));
  const value = match?.[1]?.trim();
  if (!value) {
    throw new Error(`page-analysis-skill/invalid-frontmatter: "${key}" must be a non-empty string in ${skillUrl.href}`);
  }
  return value;
}

function load(): { name: string; description: string; content: string } {
  let document: string;
  try {
    document = readFileSync(skillUrl, 'utf8');
  } catch (error) {
    throw new Error(`page-analysis-skill/missing: cannot read ${skillUrl.href} (${error instanceof Error ? error.message : String(error)})`);
  }
  const match = document.match(/^---\s*\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!match) throw new Error(`page-analysis-skill/invalid-frontmatter: missing YAML frontmatter in ${skillUrl.href}`);
  const content = document.slice(match[0].length).trim();
  if (!content) throw new Error(`page-analysis-skill/empty-body: no instructions after the frontmatter in ${skillUrl.href}`);
  return {
    name: requiredField(match[1], 'name'),
    description: requiredField(match[1], 'description'),
    content,
  };
}

const skill = load();

/** 页面分析面板的内置技能：作为系统级指令随插件注册，用户消息里不出现任何内部提示词。 */
export const PAGE_ANALYSIS_SKILL = skill;
