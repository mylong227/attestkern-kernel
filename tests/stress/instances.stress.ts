/**
 * 多内核实例压力（M54 深度测试装置）：多个 Runtime 共享同一 workspace（不同 store 目录、
 * 共享账本路径）——账本写入互不丢失、seq 全局单调（M48 PathLock 的端到端压力判据）。
 */
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { HashChainPromotionLedger } from '../../src/kernel/governance/hashChainPromotionLedger.ts';
import { ProcessRewardStore } from '../../src/kernel/adapters/memory/processRewardStore.ts';

test('压力：8 实例并发写晋升台账——零丢失、seq 全局连续、链可 verify', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'attestkern-instances-'));
  const dir = join(workspace, 'evolution');
  const ledgers = Array.from(
    { length: 8 },
    () => new HashChainPromotionLedger({ dir, observer: () => undefined }),
  );
  // 每实例交错晋升 10 次（并发语义：锁内 resync 让后写者追平先写者）。
  await Promise.all(
    ledgers.map(async (ledger, index) => {
      for (let i = 0; i < 10; i += 1) {
        ledger.append({ name: `skill-${String(index)}-${String(i)}`, source: 'evolution' });
        // 让出事件循环，制造真实交错。
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }),
  );
  const fresh = new HashChainPromotionLedger({ dir, observer: () => undefined });
  const report = fresh.verify();
  assert.equal(report.ok, true, `chain must verify: ${JSON.stringify(report)}`);
  assert.equal(report.count, 80, 'all 80 appends must be on the chain');
});

test('压力：奖励账本 20 写者并发 record——样本零丢失（mutate 串行队列端到端）', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'attestkern-instances-'));
  const store = new ProcessRewardStore(workspace, { maxEntries: 5_000 });
  await Promise.all(
    Array.from({ length: 20 }, (_, writer) =>
      Promise.all(
        Array.from({ length: 5 }, (_, i) =>
          store.record({
            sessionId: `sess-${String(writer)}`,
            toolName: `tool-${String(i)}`,
            targets: [],
            passed: i % 2 === 0,
            exitCode: 0,
            at: new Date().toISOString(),
          }),
        ),
      ),
    ),
  );
  const stats = await store.stats();
  assert.equal(stats.samples, 100, 'all 100 samples must survive concurrent writes');
});
