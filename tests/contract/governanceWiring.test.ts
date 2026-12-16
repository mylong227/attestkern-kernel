/**
 * 契约测试：governance 子路径的**接线**（M9 接线审计）。
 *
 * README 的「可审计」一句包含两条具体声明：
 *   1. 运行遥测是**哈希链化**的、可复核；
 *   2. 晋升台账**可复核**。
 *
 * 两条实现都真实存在且有单元判据，但 2026-11-06 的接线审计发现它们**零入边**——
 * 外部消费者拿不到，等于声明未接线。本文件只经公开子路径
 * `@attestkern/kernel/governance` 导入，钉死「声明 → 可用」：
 *   - `JsonlRuntimeTelemetry`：写入 → 跨实例续链 → verify 绿 → 篡改被检出；
 *   - `PromotionHistoryService` + `HashChainPromotionLedger`：逐行独立复核 → 篡改被检出。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import {
  AuthZenFloorPolicy,
  AuthZenRequestGuard,
  HashChainPromotionLedger,
  JsonlRuntimeTelemetry,
  PromotionHistoryService,
} from '../../src/governance.ts';
import type { AuthZenDecisionPort } from '../../src/governance.ts';

test('m9-wiring-governance-telemetry：遥测链经公开子路径可写/可续/可复核，篡改被检出', () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-gov-tel-'));
  const sink = new JsonlRuntimeTelemetry({ dir });
  const first = sink.record({
    id: 'obs-1',
    kind: 'selfcheck',
    operator: 'm9-wiring',
    configSnapshot: { probe: 1 },
    metrics: { latencyMs: 3 },
    verdict: 'pass',
    provenance: 'production',
  });
  const second = sink.record({
    id: 'obs-2',
    kind: 'selfcheck',
    operator: 'm9-wiring',
    configSnapshot: { probe: 2 },
    metrics: { latencyMs: 4 },
    verdict: 'pass',
    provenance: 'production',
  });
  assert.equal(first, 1);
  assert.equal(second, 2);
  assert.deepEqual(
    sink.verify(),
    { state: 'verified', ok: true, legacy: false, chainFieldsMissing: false, count: 2 },
    '写入两条后链必须完整',
  );

  // 跨实例续链：构造时从文件末尾恢复 prev/seq。
  const reopened = new JsonlRuntimeTelemetry({ dir });
  assert.equal(
    reopened.record({
      id: 'obs-3',
      kind: 'selfcheck',
      operator: 'm9-wiring',
      configSnapshot: { probe: 3 },
      metrics: { latencyMs: 5 },
      verdict: 'pass',
      provenance: 'production',
    }),
    3,
    '新实例必须从已有链尾续写（不是从 1 重开第二本账）',
  );
  assert.equal(reopened.read().length, 3);

  // 篡改中间行：改 metrics 但不改 hash ⇒ verify 必须红。
  const file = join(dir, 'runtime-telemetry.log');
  const lines = readFileSync(file, 'utf8').trimEnd().split('\n');
  const tampered = lines.map((line, index) =>
    index === 1 ? line.replace('"latencyMs":4', '"latencyMs":999') : line,
  );
  writeFileSync(file, `${tampered.join('\n')}\n`, 'utf8');
  const verdict = reopened.verify();
  assert.equal(verdict.ok, false, '被改写的遥测行必须使链校验失败');
  assert.equal(verdict.brokenAt, 2, '断点应指向被篡改的那一行');
});

test('m9-wiring-governance-promotion：晋升台账经公开子路径可建/可逐行复核，篡改被检出', () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-gov-ledger-'));
  const skill = (name: string): { name: string; description: string; instructions: string } => ({
    name,
    description: `${name} 描述`,
    instructions: `${name} 步骤`,
  });
  const ledger = new HashChainPromotionLedger({
    dir,
    now: () => '2026-11-06T00:00:00.000Z',
  });
  ledger.snapshotBefore([skill('a')]);
  ledger.append({ name: 'b', source: 'twist:a' });
  const service = new PromotionHistoryService(ledger, (entry) =>
    HashChainPromotionLedger.hashOf(entry),
  );

  const view = service.view();
  assert.equal(view.rows.length, 2);
  assert.equal(view.summary.verified, 2, '正常台账每行都应通过独立复核');
  assert.equal(view.rollbackTargets.length, 1, '快照锚点应可枚举（回滚入口）');

  // 篡改：把一行的 promoted.name 换掉，服务必须自行重算并检出（不抄台账整链结论）。
  const entries = ledger.list();
  const mutated = entries.map((entry, index) =>
    index === 1 && entry.promoted !== undefined
      ? { ...entry, promoted: { ...entry.promoted, name: 'evil' } }
      : entry,
  );
  const tamperedPort = {
    snapshotBefore: (skills: Parameters<typeof ledger.snapshotBefore>[0]) =>
      ledger.snapshotBefore(skills),
    append: (record: Parameters<typeof ledger.append>[0]) => ledger.append(record),
    rollback: (seq: number) => ledger.rollback(seq),
    verify: () => ledger.verify(),
    list: () => mutated,
  };
  const tamperedView = new PromotionHistoryService(tamperedPort, (entry) =>
    HashChainPromotionLedger.hashOf(entry),
  ).view();
  assert.equal(tamperedView.summary.verified, 1, '被改正文的行必须复核失败');
  assert.equal(tamperedView.summary.firstFailureSeq, 2);

  // 只读：取视图不改变台账。
  assert.equal(ledger.list().length, 2);
});

test('p1e-wiring-governance-authzen：AuthZEN floor 组合器经公开子路径可构造并执行', async () => {
  const floor: AuthZenDecisionPort = {
    evaluate: () => ({
      decision: 'deny',
      status: 'matched',
      reasons: ['内置 floor 拒绝'],
      policyVersion: 'floor-v1',
      policyHash: 'a'.repeat(64),
    }),
  };
  const combiner = new AuthZenFloorPolicy(floor, undefined, { name: 'wiring-probe' });
  const verdict = await combiner.decide({
    subject: { id: 'u', roles: [] },
    action: { name: 'tool:invoke' },
    resource: { type: 'tool', id: 'shell' },
    context: { timestamp: '2026-12-16T00:00:00Z' },
  });
  assert.equal(verdict.effective, 'deny');
  assert.equal(verdict.floor.policyVersion, 'floor-v1');
  assert.equal(AuthZenRequestGuard.inspect({
    subject: { id: 'u', roles: [] },
    action: { name: 'x' },
    resource: { type: 't', id: 'r' },
    context: { timestamp: '2026-12-16T00:00:00Z' },
  }).length, 0);
});
