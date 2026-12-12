/**
 * 覆盖补测：`src/kernel/receipts/aatVerifier.ts`（AAT 离线结构复核）。
 *
 * 既有判据走的是「真实导出 → 复核」主干；这里补的是**每条结构问题的入口**：
 *  - 缺记录（稀疏数组）/ 必填字符串为空 / 未知 actionType·outcome·trustLevel；
 *  - recordId 重复 / 会话串台 / 时间戳回退 / sequenceNumber 错位；
 *  - 创世 prevHash·parentRecordId 非 null；前驱不存在（稀疏数组）；
 *  - decision 与 delegation 的 denied/escalated 必须 pre_execution；
 *  - 授权 id 复用、authorizationRecordId 无法解析到更早 decision；
 *  - `requirePrincipal` 开关；末条 `session_hash` 直取与缺失时复算。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { AatVerifier } from '../../../../src/kernel/receipts/aatVerifier.ts';
import { AatHashing } from '../../../../src/kernel/receipts/aatHashing.ts';
import type { AatRecord } from '../../../../src/contracts/ports/receipts/aat/aatRecord.ts';

const T0 = '2026-12-06T00:00:00.000Z';
const T1 = '2026-12-06T00:00:01.000Z';
const T2 = '2026-12-06T00:00:02.000Z';

/** 造一条最小记录（链字段留给 {@link chainOf} 链接）。 */
const recordOf = (
  recordId: string,
  overrides: Partial<AatRecord> = {},
): AatRecord => ({
  recordId,
  timestamp: T0,
  agentId: 'urn:agent:test',
  agentVersion: '0.1.0',
  sessionId: 'sess-aat',
  actionType: 'tool_call',
  actionDetail: {},
  outcome: 'success',
  trustLevel: 'L0',
  parentRecordId: null,
  prevHash: null,
  ...overrides,
});

/** 顺序链接：补齐 prevHash / parentRecordId，得到可复核的线性链。 */
const chainOf = (records: readonly AatRecord[]): readonly AatRecord[] => {
  const out: AatRecord[] = [];
  let prevHash: string | null = null;
  let parentRecordId: string | null = null;
  for (const record of records) {
    const linked: AatRecord = { ...record, prevHash, parentRecordId };
    out.push(linked);
    prevHash = AatHashing.hashOf(linked);
    parentRecordId = linked.recordId;
  }
  return out;
};

/** 问题码集合。 */
const codesOf = (records: readonly AatRecord[], requirePrincipal = false): readonly string[] =>
  AatVerifier.verify(records, { requirePrincipal }).problems.map((problem) => problem.code);

test('空数组：ok、无问题，会话哈希为「空记录的 JCS 哈希」', () => {
  const verdict = AatVerifier.verify([]);
  assert.equal(verdict.ok, true);
  assert.deepEqual(verdict.problems, []);
  assert.equal(verdict.sessionHash, AatHashing.hashOfRecords([]));
});

test('合法三段链：decision → tool_call（授权绑定）→ session_end 全绿', () => {
  const records = chainOf([
    recordOf('r0', {
      actionType: 'decision',
      actionDetail: { authorization_id: 'auth-1' },
      recordPhase: 'pre_execution',
    }),
    recordOf('r1', {
      timestamp: T1,
      actionDetail: { authorization_id: 'auth-2' },
      authorizationRecordId: 'r0',
      sequenceNumber: 1,
    }),
    recordOf('r2', {
      timestamp: T2,
      actionType: 'lifecycle',
      actionDetail: { event: 'session_end', session_hash: 'committed-hash' },
      recordPhase: 'post_execution',
      sequenceNumber: 2,
    }),
  ]);
  const verdictRecords = (() => {
    // 2026-12-12 CR2 M5：session_hash 必须等于按前序记录重算的值，不能是任意自述串。
    const committed = AatHashing.hashOfRecords(records.slice(0, -1));
    const last = records.at(-1)!;
    return [...records.slice(0, -1), { ...last, actionDetail: { ...last.actionDetail, session_hash: committed } }];
  })();
  const verdict = AatVerifier.verify(verdictRecords);
  assert.equal(verdict.ok, true, JSON.stringify(verdict.problems));
  assert.equal(verdict.sessionHash, AatHashing.hashOfRecords(verdictRecords.slice(0, -1)));
});

test('缺记录 / 必填字符串为空 ⇒ MISSING_FIELD', () => {
  const sparse: AatRecord[] = [];
  sparse[1] = recordOf('r1');
  const missing = AatVerifier.verify(sparse);
  assert.ok(codesOf(sparse).includes('MISSING_FIELD'));
  assert.match(
    missing.problems[0]?.detail ?? '',
    /record at index 0 is missing/u,
  );

  const blank = recordOf('', {
    timestamp: '',
    agentId: '',
    agentVersion: '',
    sessionId: '',
  });
  const blanks = AatVerifier.verify([blank]).problems.filter(
    (problem) => problem.code === 'MISSING_FIELD',
  );
  assert.ok(blanks.length >= 5, `空字符串字段必须逐个报 MISSING_FIELD，实际 ${String(blanks.length)}`);
});

test('未知 actionType / outcome / trustLevel ⇒ 对应问题码', () => {
  const unknown = recordOf('r0', {
    actionType: 'mystery' as AatRecord['actionType'],
    outcome: 'exploded' as AatRecord['outcome'],
    trustLevel: 'L9' as AatRecord['trustLevel'],
  });
  const codes = codesOf([unknown]);
  assert.ok(codes.includes('UNKNOWN_ACTION_TYPE'), '未知动作类型归 UNKNOWN_ACTION_TYPE');
  assert.equal(codes.filter((code) => code === 'UNKNOWN_ACTION_TYPE').length, 2, '动作与结果各一次');
  assert.ok(codes.includes('MISSING_FIELD'), '未知信任档归 MISSING_FIELD');
});

test('recordId 重复 ⇒ DUPLICATE_RECORD_ID', () => {
  const records = chainOf([recordOf('dup'), recordOf('dup', { timestamp: T1 })]);
  assert.ok(codesOf(records).includes('DUPLICATE_RECORD_ID'));
});

test('会话串台 ⇒ SESSION_MISMATCH；时间戳回退 ⇒ TIMESTAMP_REGRESSION', () => {
  const records = chainOf([
    recordOf('r0', { sessionId: 'sess-1' }),
    recordOf('r1', { sessionId: 'sess-2', timestamp: '2026-12-05T23:59:59.000Z' }),
  ]);
  const codes = codesOf(records);
  assert.ok(codes.includes('SESSION_MISMATCH'));
  assert.ok(codes.includes('TIMESTAMP_REGRESSION'));
});

test('非法时间戳跳过时序比较（不产生 TIMESTAMP_REGRESSION）', () => {
  const records = chainOf([recordOf('r0', { timestamp: 'not-a-date' })]);
  assert.equal(codesOf(records).includes('TIMESTAMP_REGRESSION'), false);
});

test('sequenceNumber 与位置不符 ⇒ SEQUENCE_GAP；缺省则跳过', () => {
  const records = chainOf([
    recordOf('r0', { sequenceNumber: 0 }),
    recordOf('r1', { timestamp: T1, sequenceNumber: 5 }),
  ]);
  const problems = AatVerifier.verify(records).problems;
  assert.ok(problems.some((problem) => problem.code === 'SEQUENCE_GAP'));
});

test('创世记录的 prevHash / parentRecordId 必须为 null ⇒ 两条 CHAIN_BROKEN', () => {
  const genesis = recordOf('r0', { prevHash: 'f'.repeat(64), parentRecordId: 'phantom' });
  const problems = AatVerifier.verify([genesis]).problems;
  const broken = problems.filter((problem) => problem.code === 'CHAIN_BROKEN');
  assert.equal(broken.length, 2);
  assert.match(broken.map((problem) => problem.detail).join(' '), /genesis/u);
});

test('非创世记录的前驱哈希 / parentRecordId 必须与上一条一致 ⇒ CHAIN_BROKEN', () => {
  const records = chainOf([recordOf('r0'), recordOf('r1', { timestamp: T1 })]);
  const tampered = records.map((record, index) =>
    index === 1
      ? { ...record, prevHash: 'f'.repeat(64), parentRecordId: 'wrong' }
      : record,
  );
  const codes = codesOf(tampered);
  assert.equal(codes.filter((code) => code === 'CHAIN_BROKEN').length, 2);
});

test('前驱记录缺失（稀疏数组）⇒ 链校验直接跳过、不误报', () => {
  const first = recordOf('r0');
  const second = recordOf('r1', {
    timestamp: T1,
    prevHash: AatHashing.hashOf(first),
    parentRecordId: first.recordId,
  });
  const sparse: AatRecord[] = [];
  sparse[1] = second;
  // 第二条记录之前的"前驱"位置（索引 0）是空的 ⇒ verifyChain 返回、不报链错。
  assert.equal(codesOf(sparse).includes('CHAIN_BROKEN'), false);
});

test('decision 的 denied / escalated 必须是 pre_execution ⇒ PRE_EXECUTION_REQUIRED', () => {
  const denied = recordOf('d0', {
    actionType: 'decision',
    outcome: 'denied',
    recordPhase: 'post_execution',
  });
  const escalated = recordOf('d1', {
    timestamp: T1,
    actionType: 'decision',
    outcome: 'escalated',
  });
  const codes = codesOf(chainOf([denied, escalated]));
  assert.equal(codes.filter((code) => code === 'PRE_EXECUTION_REQUIRED').length, 2);

  const allowed = chainOf([
    recordOf('d2', {
      actionType: 'decision',
      actionDetail: { authorization_id: 'auth' },
      recordPhase: 'pre_execution',
    }),
  ]);
  assert.equal(codesOf(allowed).includes('PRE_EXECUTION_REQUIRED'), false);
});

test('delegation 的 denied 必须是 pre_execution ⇒ PRE_EXECUTION_REQUIRED', () => {
  const delegation = recordOf('g0', {
    actionType: 'delegation',
    outcome: 'denied',
    recordPhase: 'post_execution',
  });
  assert.ok(codesOf([delegation]).includes('PRE_EXECUTION_REQUIRED'));
});

test('授权 id 复用 ⇒ AUTHORIZATION_REUSED；空/非字符串跳过', () => {
  const reused = chainOf([
    recordOf('r0', {
      actionType: 'decision',
      actionDetail: { authorization_id: 'auth-same' },
      recordPhase: 'pre_execution',
    }),
    recordOf('r1', {
      timestamp: T1,
      actionType: 'decision',
      actionDetail: { authorization_id: 'auth-same' },
      recordPhase: 'pre_execution',
    }),
  ]);
  const codes = codesOf(reused);
  assert.ok(codes.includes('AUTHORIZATION_REUSED'));

  const oddValues = chainOf([
    recordOf('p0', {
      actionType: 'decision',
      actionDetail: { authorization_id: 42 },
      recordPhase: 'pre_execution',
    }),
    recordOf('p1', {
      timestamp: T1,
      actionType: 'decision',
      actionDetail: { authorization_id: '' },
      recordPhase: 'pre_execution',
    }),
  ]);
  assert.equal(codesOf(oddValues).includes('AUTHORIZATION_REUSED'), false);
});

test('authorizationRecordId 必须解析到更早的 decision ⇒ 否则 CHAIN_BROKEN', () => {
  const dangling = chainOf([
    recordOf('r0', {
      actionType: 'decision',
      actionDetail: { authorization_id: 'auth-1' },
      recordPhase: 'pre_execution',
    }),
    recordOf('r1', { timestamp: T1, authorizationRecordId: 'does-not-exist' }),
  ]);
  assert.ok(codesOf(dangling).includes('CHAIN_BROKEN'));

  const resolved = chainOf([
    recordOf('r0', {
      actionType: 'decision',
      actionDetail: { authorization_id: 'auth-1' },
      recordPhase: 'pre_execution',
    }),
    recordOf('r1', { timestamp: T1, authorizationRecordId: 'r0' }),
  ]);
  assert.equal(codesOf(resolved).includes('CHAIN_BROKEN'), false);
});

test('requirePrincipal：缺 principal 才报 PRINCIPAL_MISSING', () => {
  const records = chainOf([recordOf('r0')]);
  assert.ok(codesOf(records, true).includes('PRINCIPAL_MISSING'));
  assert.equal(codesOf(records, false).includes('PRINCIPAL_MISSING'), false);

  const withPrincipal = chainOf([recordOf('r0', { principal: 'user:alice' })]);
  assert.equal(codesOf(withPrincipal, true).includes('PRINCIPAL_MISSING'), false);
});

test('末条无 session_hash 时按全量记录复算会话哈希', () => {
  const records = chainOf([recordOf('r0'), recordOf('r1', { timestamp: T1 })]);
  const verdict = AatVerifier.verify(records);
  assert.equal(verdict.sessionHash, AatHashing.hashOfRecords(records));

  const nonString = chainOf([
    recordOf('r0', { actionDetail: { session_hash: 123 } }),
  ]);
  assert.equal(
    AatVerifier.verify(nonString).sessionHash,
    AatHashing.hashOfRecords(nonString),
    '非字符串 session_hash 必须回退到复算',
  );
});
