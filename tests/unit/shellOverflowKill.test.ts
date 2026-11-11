/**
 * shell 输出超限只允许**一次**树杀（2026-11-11 审计 P2 的判据补齐）。
 *
 * 缺陷形态：`collector.bytes` 封顶后不再增长，于是后续**每一块**数据都满足「超限」分支，
 * 每块都调一次树杀；Windows 上每次树杀是一次 `taskkill.exe`（10MB 洪泛 ≈150 次 spawn），
 * 既拖慢真正能止血的那次 kill，也刷爆 EDR/AV。
 *
 * 本案用注入的**计数终止器**（不真杀，让子进程自然吐完）把「调用次数」变成可断言事实：
 * 旧实现在 40 块洪泛下会调用数十次，修复后恰好 1 次。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'vitest';

import { ShellProcessRunner } from '../../src/kernel/adapters/tool/shell/shellProcessRunner.ts';

test('shell 输出超限：整棵树只终止一次（不得每块数据都树杀）', async () => {
  const dir = mkdtempSync(join(process.cwd(), '.tmp', 'shell-overflow-'));
  try {
    const script = join(dir, 'flood.mjs');
    // 40 块 × 4 KiB、每块间隔 5ms：远超 1 KiB 上限，且足以形成多块后续数据。
    writeFileSync(
      script,
      [
        "const chunk = 'x'.repeat(4096);",
        'for (let index = 0; index < 40; index += 1) {',
        '  process.stdout.write(chunk);',
        '  await new Promise((resolve) => setTimeout(resolve, 5));',
        '}',
        '',
      ].join('\n'),
      'utf8',
    );
    let kills = 0;
    const runner = new ShellProcessRunner(() => {
      kills += 1;
    });
    const outcome = await runner.run(`"${process.execPath}" "${script}"`, {
      cwd: dir,
      env: { ...process.env },
      timeoutMs: 30_000,
      maxBufferBytes: 1024,
    });
    assert.equal(outcome.overflowed, true, '输出必须被判超限');
    assert.equal(kills, 1, `超限只允许终止一次（实际 ${String(kills)} 次）`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
