/** 有界 JSONL 记录（P2：三处手写 IO 收敛后的共享判据）。 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { FailureReflectionStore } from '../../src/kernel/adapters/memory/failureReflectionStore.ts';

test('JsonlBoundedLog：坏行跳过、有界保留、原子写尾换行', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-jsonlog-'));
  try {
    const path = join(dir, 'reflections.jsonl');
    const store = new FailureReflectionStore(dir, { path, maxEntries: 2 });
    await store.remember({
      toolName: 'shell',
      targets: ['a.ts'],
      command: 'npm test',
      exitCode: 1,
      digest: 'first',
    });
    await store.remember({
      toolName: 'shell',
      targets: ['b.ts'],
      command: 'npm test',
      exitCode: 1,
      digest: 'second',
    });
    // 手工插入坏行：读取应跳过而不是丢光整份历史。
    writeFileSync(path, `${readFileSync(path, 'utf8')}{ not json\n`, 'utf8');
    await store.remember({
      toolName: 'shell',
      targets: ['c.ts'],
      command: 'npm test',
      exitCode: 1,
      digest: 'third',
    });
    const recalled = await store.recall({ targets: ['a.ts', 'b.ts', 'c.ts'], limit: 5 });
    assert.equal(recalled.length, 2, 'maxEntries=2 时只保留最近两条');
    assert.deepEqual(
      recalled.map((entry) => entry.digest).sort(),
      ['second', 'third'],
    );
    const text = readFileSync(path, 'utf8');
    assert.ok(text.endsWith('\n'));
    assert.ok(!text.includes('not json'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
