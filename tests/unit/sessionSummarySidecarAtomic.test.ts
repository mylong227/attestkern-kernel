/**
 * 会话旁路摘要的原子写（2026-11-08 审计 P3：又一处手写 tmp+rename 收敛到 `AtomicFileWriter`）。
 *
 * 判据：并发写同一旁路文件后
 *  1. 每笔写都成功（唯一临时名，互不踩踏）；
 *  2. 落盘文件仍可解析、形状合法（`version`/`size`/`summary` 且 `size` 与摘要同源）；
 *  3. 目录里没有 `.tmp` 残留（成功后临时文件已被 rename 消费）。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { SessionSummarySidecar } from '../../src/kernel/adapters/storage/sessionSummarySidecar.ts';
import type { SessionSummary } from '../../src/kernel/adapters/storage/sessionSummaryBuilder.ts';

/** 摘要夹具（`turns` 用来区分并发写者）。 */
const summaryOf = (turns: number): SessionSummary => ({
  mock: false,
  label: `turns-${String(turns)}`,
  turns,
  updatedAt: '2026-11-08T00:00:00.000Z',
  activeMs: 1_000,
  idleGaps: 0,
});

test('并发写旁路摘要：落盘为可解析 JSON，且无 .tmp 残留', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-sidecar-atomic-'));
  try {
    const jsonl = join(dir, 'sess_atomic.jsonl');
    const sidecar = new SessionSummarySidecar();
    writeFileSync(jsonl, '{"type":"user"}\n', 'utf8');

    const writers = Array.from({ length: 8 }, (_unused, turns) => turns);
    const results = await Promise.all(
      writers.map((turns) =>
        sidecar.writeSessionSummary(jsonl, turns, summaryOf(turns)),
      ),
    );
    assert.deepEqual(
      results,
      writers.map(() => true),
      '每笔并发写都必须成功（唯一临时名，不互相踩踏）',
    );

    const target = SessionSummarySidecar.sessionSummaryPath(jsonl);
    const raw = readFileSync(target, 'utf8');
    const payload = JSON.parse(raw) as {
      version?: unknown;
      size?: unknown;
      summary?: { turns?: unknown };
    };
    assert.equal(payload.version, 1);
    assert.equal(typeof payload.size, 'number');
    assert.equal(typeof payload.summary?.turns, 'number');
    assert.ok(raw.endsWith('\n'), '格式保持不变（JSON + 换行）');

    const stored = await sidecar.readSessionSummary(jsonl);
    assert.ok(stored !== undefined, '并发写后旁路仍必须可读');
    assert.equal(stored.summary.turns, stored.size, 'size 与摘要必须来自同一次写');

    const residue = readdirSync(dir).filter((name) => name.endsWith('.tmp'));
    assert.deepEqual(residue, [], '不得留下任何临时文件');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
