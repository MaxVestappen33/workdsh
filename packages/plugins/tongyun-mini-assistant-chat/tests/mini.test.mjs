import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('mini assistant client targets the mini surface only', async () => {
  const source = await readFile(new URL('../src/client.tsx', import.meta.url), 'utf8');
  assert.match(source, /surface !== 'mini'/);
  assert.match(source, /conversation\.header/);
  assert.match(source, /workdsh\.tongyun-mini\.sessionId/);
});
