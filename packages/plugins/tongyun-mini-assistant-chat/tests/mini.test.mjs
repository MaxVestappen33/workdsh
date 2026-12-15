import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('mini assistant client targets the mini surface only', async () => {
  const source = await readFile(new URL('../src/client.tsx', import.meta.url), 'utf8');
  assert.match(source, /surface !== 'mini'/);
  assert.match(source, /conversation\.header/);
  // 每个面板模式各自一条会话，存储键集中在 panel-mode.ts。
  assert.match(source, /sessionKeyFor/);
  const modes = await readFile(new URL('../src/panel-mode.ts', import.meta.url), 'utf8');
  assert.match(modes, /workdsh\.tongyun-mini\.sessionId/);
});
