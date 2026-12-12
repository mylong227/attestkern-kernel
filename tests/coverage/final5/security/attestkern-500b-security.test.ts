/**
 * 覆盖补收口（批次 500b）：安全域残余分支（校准自主性 / 上下文污点 / 委托信任根）。
 *
 * 基线（rows11）：
 *  - `security/autonomyCalibrator.ts` 4 语句 / 5 分支 / 1 函数：非法观测早退、
 *    FIFO 截断、阈值记忆化命中、空类单元副本；
 *  - `security/contextTaint/contextTaintAccumulator.ts` 0 / 3：收缩重置、非工具事件、
 *    结果侧缺 callId / 未知 callId 的跳过；
 *  - `security/contextTaint/contextTaint.ts` 0 / 2：空白内容、file/local 信任级、
 *    分块上限 FIFO；
 *  - `security/delegationTrustRegistry.ts` 3 / 4：非法快照 fail-closed 与字段过滤。
 */
import assert from 'node:assert/strict';
import { mkdtempSync,rmSync,writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll,test } from 'vitest';

import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import { AutonomyCalibrator } from '../../../../src/kernel/security/autonomyCalibrator.ts';
import { ContextTaint } from '../../../../src/kernel/security/contextTaint/contextTaint.ts';
import { DelegationTrustRegistry } from '../../../../src/kernel/security/delegationTrustRegistry.ts';
import { ToolRiskScorer } from '../../../../src/kernel/security/toolRiskScorer.ts';

const roots: string[] = [];

/** 新建独立临时根（afterAll 统一清理）。 */
const rootOf = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-500b-sec-'));
  roots.push(root);
  return root;
};

afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

const budgets = {
  READ_ONLY: { alpha: 0.1 },
  STATE_MUTATING: { alpha: 0.1 },
  PRIVILEGED_ACTUATE: { alpha: 0.1 },
} as const;

/** 造会话事件。 */
const eventOf = (
  type: SessionEvent['type'],
  payload: Record<string, unknown>,
  seq: number,
): SessionEvent => ({
  id: `ev-${String(seq)}`,
  type,
  sessionId: 'sess-taint',
  timestamp: '2026-12-06T00:00:00.000Z',
  seq,
  payload,
});

test('AutonomyCalibrator：非法观测早退、FIFO 截断、阈值记忆化命中与空类副本', () => {
  const calibrator = new AutonomyCalibrator(budgets, 1, 2);
  calibrator.observe('READ_ONLY', Number.NaN, 0);
  calibrator.observe('READ_ONLY', 0.5, 2 as never);
  calibrator.observe('NOT_A_CLASS' as never, 0.5, 0);
  assert.equal(calibrator.unitsOf('READ_ONLY').length, 0, '非法观测一律不入集');

  for (let index = 0; index < 4; index += 1) {
    calibrator.observe('READ_ONLY', index / 10, 0);
  }
  const units = calibrator.unitsOf('READ_ONLY');
  assert.equal(units.length, 2, 'maxUnitsPerClass=2 的 FIFO 截断');
  assert.deepEqual(
    units.map((unit) => unit.score),
    [0.2, 0.3],
    '保留最新的两个单元',
  );

  const first = calibrator.thresholdFor('READ_ONLY');
  const second = calibrator.thresholdFor('READ_ONLY');
  assert.deepEqual(second, first, '摘要未变 ⇒ 记忆化命中返回同一结论');
  assert.equal(calibrator.unitsOf('STATE_MUTATING').length, 0, '未观测类返回空数组');
});

test('DelegationTrustRegistry.load：非法快照 fail-closed、缺省字段回落空表', () => {
  const dir = rootOf();
  assert.equal(DelegationTrustRegistry.load(join(dir, 'missing.json')).issuers().length, 0);

  const arrayPath = join(dir, 'array.json');
  writeFileSync(arrayPath, '[]', 'utf8');
  assert.throws(() => DelegationTrustRegistry.load(arrayPath), /DELEGATION_TRUST_SNAPSHOT_INVALID/u);

  const nullPath = join(dir, 'null.json');
  writeFileSync(nullPath, 'null', 'utf8');
  assert.throws(() => DelegationTrustRegistry.load(nullPath), /DELEGATION_TRUST_SNAPSHOT_INVALID/u);

  // 2026-12-12 CR P1-2：字段存在但形状不符一律 fail-closed（旧实现静默过滤，
  // 漂移的吊销表会被读成「没有任何吊销」⇒ 已吊销令牌重新可用）。
  const nonArrayPath = join(dir, 'non-array.json');
  writeFileSync(nonArrayPath, JSON.stringify({ issuers: 'nope', revoked: 7 }), 'utf8');
  assert.throws(
    () => DelegationTrustRegistry.load(nonArrayPath),
    /DELEGATION_TRUST_SNAPSHOT_INVALID/u,
  );

  const mixedPath = join(dir, 'mixed.json');
  writeFileSync(
    mixedPath,
    JSON.stringify({
      issuers: [{}, { kid: 'k-bad', publicKeySsh: 7 }],
      revoked: [1, 'token-1'],
    }),
    'utf8',
  );
  assert.throws(
    () => DelegationTrustRegistry.load(mixedPath),
    /DELEGATION_TRUST_SNAPSHOT_INVALID/u,
    '非法 issuer / 非字符串吊销项不得被静默过滤',
  );

  // 字段整体缺失仍按空表兼容（旧快照）。
  const minimalPath = join(dir, 'minimal.json');
  writeFileSync(minimalPath, JSON.stringify({}), 'utf8');
  const empty = DelegationTrustRegistry.load(minimalPath);
  assert.deepEqual(empty.issuers(), []);
  assert.deepEqual(empty.revokedTokens(), []);
});

test('ToolRiskScorer：缺省参数为空对象、未知意图/风险回落基线权重', () => {
  const noArgs = ToolRiskScorer.featuresOf({ toolName: 'mystery-tool' } as never);
  assert.equal(noArgs.argKeys, 0, '未给 args ⇒ 参数广度为 0');
  assert.equal(noArgs.mutating, false);

  const score = ToolRiskScorer.scoreOf({
    toolName: 'mystery-tool',
    argKeys: 0,
    intentKind: 'weird' as never,
    intentRisk: 'weird' as never,
    mutating: false,
  });
  assert.equal(Number.isFinite(score), true, '未知意图/风险也必须给出有限分数');
});

test('ContextTaint：空白忽略、file 信任级抬到 MIXED_TAINT、分块上限 FIFO', () => {
  const taint = ContextTaint.fromEvents([]);
  taint.observe('   ', 'external');
  assert.equal(taint.level, 'TRUSTED_ONLY', '纯空白内容不抬高污点');

  taint.observe('x', 'file');
  assert.equal(taint.level, 'MIXED_TAINT', 'file/local 只抬到 MIXED_TAINT');

  for (let index = 0; index < 300; index += 1) {
    taint.observe(`chunk-${String(index)}`, 'external');
  }
  assert.equal(taint.level, 'UNTRUSTED_INGESTED');
  assert.equal(taint.merkleRoot().length, 64);
  assert.equal(taint.systemPromptDigest().length, 64);
});

test('ContextTaintAccumulator：收缩重置、非工具事件与结果侧跳过分支', () => {
  const accumulator = ContextTaint.accumulator();
  const full = [
    eventOf('tool_call', { callId: 'c-1', name: 'shell' }, 1),
    eventOf('system', { content: 'system prompt' }, 2),
    eventOf('tool_result', { callId: 'c-1', ok: true, output: 'done' }, 3),
    eventOf('user', { content: 'hi' }, 4),
    eventOf('tool_result', { callId: 'c-1', ok: false, output: 'boom' }, 5),
    eventOf('tool_result', { callId: 42, ok: true, output: 'x' }, 6),
    eventOf('tool_result', { callId: 'unknown', ok: true, output: 'x' }, 7),
  ];
  const taint = accumulator.apply(full);
  assert.notEqual(taint.level, 'TRUSTED_ONLY', '工具输出（file 信任级）已抬高污点');

  // 事件流收缩（M86 回滚）⇒ 全量重折：游标回到 0，旧工具名清空。
  const shrunk = accumulator.apply(full.slice(0, 1));
  assert.equal(shrunk.level, 'TRUSTED_ONLY', '收缩后从空污点重新折叠');
});
