/**
 * prompt cache 读数台账判据（M64）：台账覆盖式单槽、TurnRunner 读数组装（缺字段不臆造）、
 * 哨兵 context 分区缓存读数呈现（absent ≠ degraded）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ContextCacheReadoutLedger } from '../../src/kernel/observability/contextCacheReadoutLedger.ts';
import { CacheHitRateWatch } from '../../src/kernel/observability/cacheHitRateWatch.ts';
import { KernelSentinel } from '../../src/kernel/bootstrap/kernelSentinel.ts';
import type { AttestKernel } from '../../src/index.ts';
import type { KernelHealthSection } from '../../src/contracts/ports/composition/kernelHealth/kernelHealthSection.ts';

/** 哨兵替身内核：context 分区探测所需只读面（无语义召回、有/无缓存读数两态）。 */
const fakeKernel = (): AttestKernel =>
  ({
    config: {},
    runtime: { sandbox: { name: 'fake' }, embedding: undefined },
    receipts: undefined,
    telemetry: undefined,
    agent: { runningSessionIds: () => [] as readonly string[] },
  }) as unknown as AttestKernel;

const contextOf = (kernel: AttestKernel, cacheReadout?: () => unknown): KernelHealthSection =>
  new KernelSentinel({ kernel, ...(cacheReadout !== undefined ? { cacheReadout: cacheReadout as () => undefined } : {}) })
    .report()
    .sections.find((section) => section.name === 'context')!;

test('m64-prompt-cache-evidence: 台账覆盖式单槽——record 覆盖旧值，latest 未记录为 undefined', () => {
  const ledger = new ContextCacheReadoutLedger();
  assert.equal(ledger.latest(), undefined);
  ledger.record({ recordedAtMs: 1, prefixReuseRatio: 0.5, promptTokens: 100, cachedPromptTokens: 40 });
  ledger.record({ recordedAtMs: 2, prefixReuseRatio: 0.8, promptTokens: 100, cachedPromptTokens: 90 });
  const latest = ledger.latest();
  assert.equal(latest?.recordedAtMs, 2);
  assert.equal(latest?.cachedPromptTokens, 90);
  // 浅拷贝入账：不持有调用方对象引用。
  const source = { recordedAtMs: 3 };
  ledger.record(source);
  source.recordedAtMs = 999;
  assert.equal(ledger.latest()?.recordedAtMs, 3);
});

test('m65-cache-aware-tail: 累计面——Σ/Σ 只收同时上报 prompt+cached 的读数（review-r6 P1-1）', () => {
  const ledger = new ContextCacheReadoutLedger();
  assert.equal(ledger.totals(), undefined);
  ledger.record({ recordedAtMs: 1, promptTokens: 100, cachedPromptTokens: 40 });
  ledger.record({ recordedAtMs: 2, prefixReuseRatio: 0.9 }); // 未上报 cached：不计入累计
  ledger.record({ recordedAtMs: 3, promptTokens: 100 }); // 有 prompt 无 cached：同上
  for (let i = 4; i < 8; i++) {
    ledger.record({ recordedAtMs: i, promptTokens: 100, cachedPromptTokens: 77.5 });
  }
  const totals = ledger.totals();
  assert.deepEqual(totals, { promptTokens: 500, cachedPromptTokens: 350, calls: 5 });
  // 组合判定：Σ/Σ = 70% 高于门限 50% ⇒ 不告警；门限 90% ⇒ 告警（calls=5 达保守判定下限）。
  const sample = {
    promptTokens: totals!.promptTokens,
    cachedPromptTokens: totals!.cachedPromptTokens,
    cachedPromptTokensReported: totals!.cachedPromptTokens,
    calls: totals!.calls,
    hitRate: Math.round((totals!.cachedPromptTokens / totals!.promptTokens) * 1000) / 10,
  };
  assert.equal(new CacheHitRateWatch(50).inspect(sample), undefined);
  const breach = new CacheHitRateWatch(90).inspect(sample);
  assert.ok(breach !== undefined && breach.hitRate === 70);
  const expired = new CacheHitRateWatch(90).evaluate({
    ...sample, hitRate: 0, cachedPromptTokens: 0, cachedPromptTokensReported: 0,
    prefixReuseRatio: 1, gapMs: 61_000, ttlMs: 60_000,
  });
  assert.equal(expired?.cause, 'ttl-expired');
});

test('m64-prompt-cache-evidence: 哨兵呈现——有读数 ⇒ ok + cache 字段；无读数 ⇒ absent（absent≠degraded）', () => {
  // 无读数：语义召回未请求 + 无缓存观测 ⇒ absent。
  const absent = contextOf(fakeKernel());
  assert.equal(absent.status, 'absent');
  assert.equal(absent.detail === undefined || (absent.detail as Record<string, unknown>)['cache'] === undefined, true);
  // 有读数：context 分区 ok，cache 读数如实呈现。
  const withReadout = contextOf(fakeKernel(), () => ({
    recordedAtMs: 42,
    prefixReuseRatio: 0.81,
    promptTokens: 1200,
    cachedPromptTokens: 900,
  }));
  assert.equal(withReadout.status, 'ok');
  const cache = (withReadout.detail as Record<string, unknown>)['cache'] as Record<string, unknown>;
  assert.equal(cache['prefixReuseRatio'], 0.81);
  assert.equal(cache['cachedPromptTokens'], 900);
  assert.equal(cache['recordedAtMs'], 42);
});
