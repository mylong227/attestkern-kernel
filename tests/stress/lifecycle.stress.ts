/**
 * 生命周期压力（M54 深度测试装置）：open → issue → consume → 重开循环 ×30——
 * 账本续链语义跨重启稳定、seenIds 永不重签口径跨重启一致、追加行无丢失（fd 泄漏端到端判据）。
 */
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { DurableJsonlAppender } from '../../src/kernel/util/durableJsonlAppender.ts';
import { AuthorizationLedger } from '../../src/kernel/receipts/authorizationLedger.ts';

const workspace = await mkdtemp(join(tmpdir(), 'attestkern-lifecycle-'));

test('压力：账本 append/重读循环 ×50——行数单调、读回完整（无 fd 泄漏导致的写失败）', async () => {
  const path = join(workspace, 'cycle.jsonl');
  const appender = new DurableJsonlAppender(path);
  for (let cycle = 0; cycle < 50; cycle += 1) {
    appender.appendSync(JSON.stringify({ cycle }));
    // 每 10 轮模拟「进程重启」重读：读路径完好、行数单调。
    if (cycle % 10 === 9) {
      const lines = appender.readSync();
      assert.equal(lines.length, cycle + 1, `cycle ${String(cycle)}: read-back must see all lines`);
    }
  }
  const lines = appender.readSync();
  assert.equal(lines.length, 50);
  assert.equal(JSON.parse(lines[49] ?? '{}').cycle, 49);
});

test('压力：授权台账 open/issue/consume 重启循环 ×30——唯一性口径跨重启一致', async () => {
  const path = join(workspace, 'auth-cycle.jsonl');
  const clock = (): number => Date.parse('2026-11-13T00:00:30.000Z');
  for (let cycle = 0; cycle < 30; cycle += 1) {
    const ledger = AuthorizationLedger.open(path, clock);
    const token = ledger.issue({
      decisionId: `dec:call-${String(cycle)}`,
      requestDigest: 'a'.repeat(64),
      policySnapshotHash: 'b'.repeat(64),
      now: new Date('2026-11-13T00:00:00.000Z'),
    });
    const consumed = ledger.consume(
      token.authorizationId,
      'a'.repeat(64),
      'b'.repeat(64),
      new Date('2026-11-13T00:00:10.000Z'),
    );
    assert.equal(consumed.ok, true, `cycle ${String(cycle)} consume`);
    // 重启后同 id 不可再签发（seenIds 跨重启一致；重签会让下次 open 重放抛 duplicate）。
    assert.throws(
      () =>
        ledger.issue({
          decisionId: `dec:call-${String(cycle)}`,
          requestDigest: 'a'.repeat(64),
          policySnapshotHash: 'b'.repeat(64),
          now: new Date('2026-11-13T00:00:20.000Z'),
        }),
      /duplicate/,
      `cycle ${String(cycle)}: re-issue must fail`,
    );
  }
  const raw = await readFile(path, 'utf8');
  const lines = raw.split('\n').filter((line) => line !== '');
  assert.equal(lines.length, 60, '30 issue + 30 consume, no torn lines');
});
