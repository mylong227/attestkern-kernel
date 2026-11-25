/**
 * shell 输出超限只允许**一次**树杀（2026-11-11 审计 P2 的判据补齐）。
 *
 * 缺陷形态：`collector.bytes` 封顶后不再增长，于是后续**每一块**数据都满足「超限」分支，
 * 每块都调一次树杀；Windows 上每次树杀是一次 `taskkill.exe`（10MB 洪泛 ≈150 次 spawn），
 * 既拖慢真正能止血的那次 kill，也刷爆 EDR/AV。
 *
 * 本案用注入的**计数终止器**（不真杀，让子进程自然吐完）把「调用次数」变成可断言事实：
 * 旧实现在 40 块洪泛下会调用数十次，修复后恰好 1 次。
 *
 * 稳定性（2026-11-11 全量门禁实跑暴露）：注入的终止器不杀进程 ⇒ 子进程可能比「放弃等待」
 * 更晚退出，而它若把**工作目录**设成临时脚本目录，Windows 上该目录会被进程句柄钉住
 * （rmSync EBUSY）。故子进程 cwd 用仓库根（只读脚本），清理带重试。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { ShellProcessRunner } from '../../src/kernel/adapters/tool/shell/shellProcessRunner.ts';

test('shell 输出超限：整棵树只终止一次（不得每块数据都树杀）', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'shell-overflow-'));
  try {
    const script = join(dir, 'flood.mjs');
    // 40 块 × 4 KiB、每块间隔 2ms：远超 1 KiB 上限，且足以形成多块后续数据。
    writeFileSync(
      script,
      [
        "const chunk = 'x'.repeat(4096);",
        'for (let index = 0; index < 40; index += 1) {',
        '  process.stdout.write(chunk);',
        '  await new Promise((resolve) => setTimeout(resolve, 2));',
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
      // 子进程的 cwd 不能用临时脚本目录：注入的终止器不杀进程时，句柄会钉住该目录。
      cwd: process.cwd(),
      env: { ...process.env },
      timeoutMs: 30_000,
      maxBufferBytes: 1024,
    });
    assert.equal(outcome.overflowed, true, '输出必须被判超限');
    assert.equal(kills, 1, `超限只允许终止一次（实际 ${String(kills)} 次）`);
  } finally {
    // Windows 上刚退出的进程可能短暂持有目录句柄：清理带重试，避免把清理当断言失败。
    rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
});
