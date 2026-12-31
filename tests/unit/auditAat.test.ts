/**
 * AAT 决策级审计：链式审计记录 + 导出/复核的回归判据。
 *
 * 钉住四件事：
 *  1. `AuditRecorder` 追加的 `audit` 事件形成 prevHash → hash 线性链，坏链构造期 fail-closed；
 *  2. `AatExporter` 把 decision / tool_call / tool_response / lifecycle 映射为 AAT 记录，
 *     并把 tool_call 绑定到执行前 decision 的 recordId；
 *  3. `AatExporter.verify` 对改内容/断链/重复 ID/缺 principal 给出问题码；
 *  4. 会话关闭记录的 `session_hash` 可复算。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { AatExporter, AuditChainError, AuditRecorder } from '../../src/receipts.ts';
import { PolicySnapshotBuilder } from '../../src/governance.ts';
import { AppendOnlyEventLog } from '../../src/kernel/core/appendOnlyEventLog.ts';
import { SessionRecorder } from '../../src/kernel/composition/sessionRecorder.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';
import { eventFactory } from '../../src/kernel/composition/eventFactory.ts';
import type { AatRecord } from '../../src/receipts.ts';

const AT = new Date(Date.now() + 60_000).toISOString();
const AAT_CLOSE = new Date(Date.now() + 120_000).toISOString();

test('验证审计导出区分中断、失败与正常返回，损坏或阶段不明的记录不报成功', () => {
  const payloads = [
    null, { schemaVersion: 1 }, { schemaVersion: 1, phase: 'invalid' },
    { schemaVersion: 1, phase: 'interrupted', turnId: 'blocked' },
    { schemaVersion: 1, phase: 'returned', verification: { state: 'failed' } },
    { schemaVersion: 1, phase: 'returned', review: { state: 'error' } },
    { schemaVersion: 1, phase: 'returned', stopReason: 'converged', verification: { state: 'passed', planId: 'ok' } },
    { schemaVersion: 1, phase: 'returned', verification: { state: 'passed' } },
    { schemaVersion: 1, phase: 'returned', stopReason: 'max_steps', verification: { state: 'passed' } },
    { schemaVersion: 1, phase: 'returned', stopReason: 'converged', verification: { state: 'stale' } },
    { schemaVersion: 1, phase: 'returned', stopReason: 'converged', verification: { state: 'passed' }, review: { blocking: 1 } },
    { schemaVersion: 1, phase: 'returned', stopReason: 'converged', verification: { state: 'passed' }, review: null },
    { schemaVersion: 1, phase: 'returned', stopReason: 'converged', verification: { state: 'passed' },
      review: { state: 'findings', blocking: 0, coverage: 'complete' } },
    { schemaVersion: 1, phase: 'returned', stopReason: 'converged', verification: { state: 'passed' },
      review: { state: 'completed', blocking: 0, coverage: 'unknown' } },
  ];
  const { records } = AatExporter.build(payloads.map((payload, i) => ({
    id: String(i), type: 'turn_verification' as const, sessionId: 's', seq: i + 1, timestamp: AT, payload,
  })), { agentId: 'urn:agent:test', agentVersion: '1', principal: 'alice', trustLevel: 'L1', now: new Date(AAT_CLOSE) });
  const turns = records.filter(record => record.actionDetail['event'] === 'turn_verification');
  assert.deepEqual(turns.map(row => row.outcome),
    ['failure', 'escalated', 'failure', 'escalated', 'failure', 'failure', 'success',
      'escalated', 'escalated', 'escalated', 'failure', 'success', 'success', 'escalated']);
  assert.equal(turns[8]?.actionDetail['stop_reason'], 'max_steps');
  assert.equal(turns[0]?.actionDetail['phase'], null);
  assert.equal(turns[3]?.actionDetail['turn_id'], 'blocked');
  assert.equal(turns[6]?.actionDetail['plan_id'], 'ok');
});

test('回合中断、恢复与执行结果保留阶段、请求号和失败标记', () => {
  const events = [
    { type: 'turn_interrupted', payload: { requestId: 'r1', reason: 'approval' } },
    { type: 'turn_resumed', payload: { requestId: 'r1', action: 'approve' } },
    { type: 'turn_interrupted', payload: {} },
    { type: 'turn_resumed', payload: {} },
    { type: 'effect', payload: { decision: 'deny' } },
    { type: 'effect', payload: { outcome: 'ok' } },
  ] as const;
  const { records } = AatExporter.build(events.map((item, index) => ({
    ...item, id: String(index), seq: index + 1, sessionId: 's', timestamp: AT,
  })), { agentId: 'urn:agent:test', agentVersion: '1', principal: 'alice', trustLevel: 'L1', now: new Date(AAT_CLOSE) });
  const lifecycle = records.filter((record) => record.actionType === 'lifecycle');
  assert.deepEqual(lifecycle.slice(0, 4).map((record) => record.actionDetail), [
    { event: 'turn_interrupted', request_id: 'r1', reason: 'approval' },
    { event: 'turn_resumed', request_id: 'r1', action: 'approve' },
    { event: 'turn_interrupted', request_id: '', reason: '' },
    { event: 'turn_resumed', request_id: '', action: '' },
  ]);
  assert.deepEqual(lifecycle.slice(4, 6).map((record) => record.outcome), ['failure', 'success']);
  assert.equal(lifecycle.at(-1)?.actionDetail['event'], 'session_end');
});

const setup = () => {
  const log = new AppendOnlyEventLog();
  const recorder = new SessionRecorder(log, new SilentEventPort(), 'sess-aat');
  const audit = AuditRecorder.fromSink(recorder);
  return { log, recorder, audit };
};

const snapshot = PolicySnapshotBuilder.build({
  approval: 'deny',
  sandbox: 'PolicySandbox',
  rbac: { enabled: false },
  promptInjectionGuard: 'shadow',
  provenanceGuard: 'off',
  intentPolicy: 'shadow',
  selfVerify: false,
  memoryTrustedOnly: false,
  planMode: false,
  exposureMode: 'plan',
  tools: ['shell'],
});

const buildRecords = () => {
  const { recorder, audit } = setup();
  recorder.sessionMeta('/workspace', 'mock');
  audit.append({ kind: 'policy_snapshot', at: AT, snapshot });
  audit.append({
    kind: 'decision',
    at: AT,
    decisionId: 'dec:call-1',
    toolCallId: 'call-1',
    toolName: 'shell',
    requestDigest: 'a'.repeat(64),
    policySnapshotHash: snapshot.snapshotHash,
    result: 'allow',
    defaultApplied: 'allow',
    failClosed: false,
    evaluatorId: 'tool-gate',
    principal: 'user:alice',
  });
  recorder.toolCall('call-1', 'shell', { command: 'echo hi' });
  recorder.toolResult('call-1', true, 'hi');
  let sequence = 0;
  const result = AatExporter.build(recorder.allEvents(), {
    agentId: 'urn:agent:test',
    agentVersion: '0.1.0',
    principal: 'user:alice',
    trustLevel: 'L1',
    idFactory: () => `rec-${String(sequence++)}`,
    now: new Date(AAT_CLOSE),
  });
  return { recorder, audit, ...result };
};

test('AuditRecorder + AatExporter：决策记录先于工具调用，链可复核', () => {
  const { records, sessionHash } = buildRecords();
  assert.ok(records.length >= 5);
  const decisions = records.filter((record) => record.actionType === 'decision');
  const calls = records.filter((record) => record.actionType === 'tool_call');
  assert.equal(decisions.length, 1);
  assert.equal(calls.length, 1);
  assert.equal(decisions[0]?.recordPhase, 'pre_execution');
  assert.equal(calls[0]?.authorizationRecordId, decisions[0]?.recordId);
  assert.equal(calls[0]?.principal, 'user:alice');

  const verdict = AatExporter.verify(records);
  assert.equal(verdict.ok, true, JSON.stringify(verdict.problems));
  assert.equal(verdict.sessionHash, sessionHash);
  const close = records.at(-1);
  assert.equal(close?.actionDetail['event'], 'session_end');
  assert.equal(close?.actionDetail['session_hash'], sessionHash);
});

test('AatExporter.verify：改决策内容 / 断链 / 重复 ID 均可检出', () => {
  const { records } = buildRecords();
  const decisionIndex = records.findIndex((record) => record.actionType === 'decision');
  assert.ok(decisionIndex >= 0);
  const tampered = records.map((record, index) =>
    index === decisionIndex
      ? { ...record, actionDetail: { ...record.actionDetail, result: 'deny' } }
      : record,
  );
  const tamperedVerdict = AatExporter.verify(tampered);
  assert.equal(tamperedVerdict.ok, false);
  assert.ok(tamperedVerdict.problems.some((problem) => problem.code === 'CHAIN_BROKEN'));

  const deleted = records.filter((_, index) => index !== decisionIndex);
  const deletedVerdict = AatExporter.verify(deleted);
  assert.equal(deletedVerdict.ok, false);
  assert.ok(deletedVerdict.problems.some((problem) => problem.code === 'CHAIN_BROKEN'));

  const duplicated = records.map((record, index) =>
    index === 1 ? { ...record, recordId: records[0]?.recordId ?? 'x' } : record,
  );
  const duplicateVerdict = AatExporter.verify(duplicated);
  assert.equal(duplicateVerdict.ok, false);
  assert.ok(duplicateVerdict.problems.some((problem) => problem.code === 'DUPLICATE_RECORD_ID'));
});

test('AatExporter.verify：requirePrincipal 打开时缺 principal 报 PRINCIPAL_MISSING', () => {
  const { records } = buildRecords();
  const noPrincipal = records.map((record) => {
    const { principal: _principal, ...rest } = record;
    return rest;
  });
  const verdict = AatExporter.verify(noPrincipal, { requirePrincipal: true });
  assert.equal(verdict.ok, false);
  assert.ok(verdict.problems.some((problem) => problem.code === 'PRINCIPAL_MISSING'));
});

test('AuditRecorder.fromSink：既有审计链坏了必须 fail-closed', () => {
  const { recorder } = setup();
  recorder.audit({
    record: { kind: 'heartbeat', at: AT },
    prevHash: null,
    hash: 'deadbeef',
  });
  assert.throws(() => AuditRecorder.fromSink(recorder), AuditChainError);
});

test('AuditRecorder：事件日志回滚后同回合继续追加不得断链（checkpoint rollback 后的续跑）', () => {
  const { recorder, audit } = setup();
  recorder.sessionMeta('/workspace', 'mock');
  audit.append({ kind: 'policy_snapshot', at: AT, snapshot });
  const sizeAtCheckpoint = recorder.allEvents().length;
  // 检查点之后写入的审计记录，会被 rollback 截断掉。
  audit.append({ kind: 'heartbeat', at: AT });
  recorder.rewindTo(sizeAtCheckpoint);
  // 同回合继续写审计：旧实现仍用被截断的链尾作 prevHash ⇒ 下一次 fromSink 抛 AUDIT_CHAIN_BROKEN。
  audit.append({ kind: 'heartbeat', at: AT });
  const reloaded = AuditRecorder.fromSink(recorder);
  const payloads = reloaded.records();
  assert.equal(payloads.length, 2, '回滚掉的审计记录必须真的从链上消失');
  assert.equal(payloads[1]?.prevHash, payloads[0]?.hash, '续写记录的 prevHash 必须接上回滚后的链尾');
  const report = AatExporter.verify(AatExporter.build(recorder.allEvents(), {
    agentId: 'urn:agent:test',
    agentVersion: '0.1.0',
    principal: 'user:alice',
  }).records);
  assert.equal(report.ok, true, `回滚后的 AAT 必须仍可复核：${JSON.stringify(report.problems)}`);
});

test('AatExporter：覆盖全部审计 kind 与原生事件映射', () => {
  const { log, recorder, audit } = setup();
  recorder.sessionMeta('/workspace', 'mock');
  audit.append({ kind: 'policy_snapshot', at: AT, snapshot });
  audit.append({
    kind: 'decision',
    at: AT,
    decisionId: 'dec:call-1',
    toolCallId: 'call-1',
    toolName: 'shell',
    requestDigest: 'a'.repeat(64),
    policySnapshotHash: snapshot.snapshotHash,
    result: 'require_approval',
    defaultApplied: 'deny',
    failClosed: false,
    evaluatorId: 'tool-gate',
    principal: 'user:alice',
  });
  audit.append({
    kind: 'approval',
    at: AT,
    approvalId: 'ap-1',
    decisionId: 'dec:call-1',
    requestDigest: 'a'.repeat(64),
    phase: 'answer',
    result: 'approved',
    by: 'user:alice',
    expiresAt: '2026-11-09T23:00:00.000Z',
  });
  audit.append({
    kind: 'delegation',
    at: AT,
    delegationId: 'del-1',
    delegationTokenId: 'del:token-1',
    issuerKid: 'agent-a',
    parentAgentId: 'agent-a',
    childAgentId: 'agent-b',
    scopeDigest: 'b'.repeat(64),
    principal: 'user:alice',
  });
  audit.append({ kind: 'heartbeat', at: AT });
  audit.append({ kind: 'tombstone', at: AT, targetRecordId: 'r0', reason: 'gdpr' });
  audit.append({
    kind: 'context_taint',
    at: AT,
    invocationId: 'call-1',
    toolCallId: 'call-1',
    toolName: 'shell',
    taintLevel: 'UNTRUSTED_INGESTED',
    effectClass: 'PRIVILEGED_ACTUATE',
    dataPlaneMerkleRoot: 'c'.repeat(64),
    systemPromptDigest: 'd'.repeat(64),
    stepUpReceiptHash: 'e'.repeat(64),
  });
  recorder.toolCall('call-1', 'shell', { command: 'echo hi' });
  recorder.toolResult('call-1', true, 'hi');
  log.append(eventFactory.question('sess-aat', [{ q: '?' }]));
  recorder.rollback('r1', true, 'rolled back');
  let sequence = 0;
  const result = AatExporter.build(recorder.allEvents(), {
    agentId: 'urn:agent:test',
    agentVersion: '0.1.0',
    principal: 'user:alice',
    trustLevel: 'L1',
    idFactory: () => `rec-${String(sequence++)}`,
    now: new Date(AAT_CLOSE),
  });
  const kinds = new Set(result.records.map((record) => record.actionType));
  for (const kind of ['decision', 'escalation', 'delegation', 'tool_call', 'tool_response', 'lifecycle']) {
    assert.ok(kinds.has(kind as never), `缺 actionType ${kind}`);
  }
  const verdict = AatExporter.verify(result.records, { requirePrincipal: true });
  assert.equal(verdict.ok, true, JSON.stringify(verdict.problems));
});

test('AatExporter.verify：字段/枚举/时序/相位/授权绑定问题码', () => {
  const { records } = buildRecords();
  const decisionIndex = records.findIndex((record) => record.actionType === 'decision');
  const toolIndex = records.findIndex((record) => record.actionType === 'tool_call');
  assert.ok(decisionIndex >= 0 && toolIndex >= 0);

  const missing = records.map((record, index) =>
    index === 0 ? { ...record, agentId: '' } : record,
  );
  assert.ok(AatExporter.verify(missing).problems.some((problem) => problem.code === 'MISSING_FIELD'));

  const unknownAction = records.map((record, index) =>
    index === 0 ? { ...record, actionType: 'bogus' as AatRecord['actionType'] } : record,
  );
  assert.ok(
    AatExporter.verify(unknownAction).problems.some((problem) => problem.code === 'UNKNOWN_ACTION_TYPE'),
  );

  const sessionMismatch = records.map((record, index) =>
    index === 1 ? { ...record, sessionId: 'other' } : record,
  );
  assert.ok(
    AatExporter.verify(sessionMismatch).problems.some((problem) => problem.code === 'SESSION_MISMATCH'),
  );

  const timestamp = records.map((record, index) =>
    index === 1 ? { ...record, timestamp: '2000-01-01T00:00:00.000Z' } : record,
  );
  assert.ok(
    AatExporter.verify(timestamp).problems.some((problem) => problem.code === 'TIMESTAMP_REGRESSION'),
  );

  const sequence = records.map((record, index) =>
    index === 1 ? { ...record, sequenceNumber: 99 } : record,
  );
  assert.ok(
    AatExporter.verify(sequence).problems.some((problem) => problem.code === 'SEQUENCE_GAP'),
  );

  const phase = records.map((record, index) =>
    index === decisionIndex
      ? { ...record, outcome: 'denied' as const, recordPhase: 'post_execution' as const }
      : record,
  );
  assert.ok(
    AatExporter.verify(phase).problems.some((problem) => problem.code === 'PRE_EXECUTION_REQUIRED'),
  );

  const unlinked = records.map((record, index) =>
    index === toolIndex ? { ...record, authorizationRecordId: 'missing' } : record,
  );
  assert.ok(
    AatExporter.verify(unlinked).problems.some((problem) => problem.code === 'CHAIN_BROKEN'),
  );
});

test('AatExporter：空事件流生成单条 session_end 且可复核', () => {
  const result = AatExporter.build([], {
    agentId: 'urn:agent:test',
    agentVersion: '0.1.0',
    idFactory: () => 'rec-0',
    now: new Date(AT),
  });
  assert.equal(result.records.length, 1);
  assert.equal(result.records[0]?.actionType, 'lifecycle');
  const verdict = AatExporter.verify(result.records);
  assert.equal(verdict.ok, true, JSON.stringify(verdict.problems));
});

test('AatExporter：同一 authorizationId 出现在两条决策 ⇒ AUTHORIZATION_REUSED', () => {
  const { recorder, audit } = setup();
  const base = {
    kind: 'decision' as const,
    at: AT,
    requestDigest: 'a'.repeat(64),
    policySnapshotHash: snapshot.snapshotHash,
    result: 'allow' as const,
    defaultApplied: 'allow' as const,
    failClosed: false,
    evaluatorId: 'tool-gate',
    authorizationId: 'auth:dec:same',
    validUntil: '2026-11-09T00:01:00.000Z',
  };
  audit.append({ ...base, decisionId: 'dec:c1', toolCallId: 'c1', toolName: 'shell' });
  audit.append({ ...base, decisionId: 'dec:c2', toolCallId: 'c2', toolName: 'shell' });
  const result = AatExporter.build(recorder.allEvents(), {
    agentId: 'urn:agent:test',
    agentVersion: '0.1.0',
    now: new Date('2026-11-09T23:59:59.000Z'),
  });
  const verdict = AatExporter.verify(result.records);
  assert.equal(verdict.ok, false);
  assert.ok(verdict.problems.some((problem) => problem.code === 'AUTHORIZATION_REUSED'));
});

test('CR2 M5：session_end 自述的 session_hash 必须与重算值一致', () => {
  const { records } = buildRecords();
  const lastIndex = records.length - 1;
  const forged = records.map((record, index) =>
    index === lastIndex
      ? { ...record, actionDetail: { ...record.actionDetail, session_hash: 'f'.repeat(64) } }
      : record,
  );
  const verdict = AatExporter.verify(forged);
  assert.equal(verdict.ok, false);
  assert.ok(verdict.problems.some((problem) => problem.code === 'SESSION_HASH_MISMATCH'));
  assert.notEqual(verdict.sessionHash, 'f'.repeat(64), '不得把记录自述值当结论回吐');
});

test('AAT 导出：混合会话事件流 fail-closed（不得把别的会话归到首个会话）', () => {
  const eventOf = (sessionId: string, id: string) => ({
    id,
    type: 'session_meta' as const,
    sessionId,
    timestamp: AT,
    payload: { workspace: '/w', model: 'mock' },
  });
  assert.throws(
    () => AatExporter.build([eventOf('s-a', 'e1'), eventOf('s-b', 'e2')] as never, { now: new Date(AT) }),
    /跨会话/u,
  );
});

test('AAT 复核：session_end.record_count 与实际条数不符 ⇒ SESSION_HASH_MISMATCH', () => {
  const { records } = buildRecords();
  const lastIndex = records.length - 1;
  const forged = records.map((record, index) =>
    index === lastIndex
      ? { ...record, actionDetail: { ...record.actionDetail, record_count: 999 } }
      : record,
  );
  const verdict = AatExporter.verify(forged);
  assert.equal(verdict.ok, false);
  assert.ok(
    verdict.problems.some((problem) => problem.code === 'SESSION_HASH_MISMATCH' && /record_count/u.test(problem.detail)),
  );
});

test('AAT 复核：畸形外部记录（缺 actionDetail / null 项）返回问题码而不是 TypeError', () => {
  const { records } = buildRecords();
  const decision = records.find((record) => record.actionType === 'decision');
  assert.ok(decision !== undefined);
  const malformed = { ...decision, actionDetail: undefined } as unknown as AatRecord;
  const verdict = AatExporter.verify([malformed, null as unknown as AatRecord]);
  assert.equal(verdict.ok, false);
  assert.ok(verdict.problems.some((problem) => problem.code === 'MISSING_FIELD'));
});

test('验证生命周期投影仅携带回合摘要，保留失败与次数，不暴露文件内容', () => {
  const { records } = AatExporter.build([{
    id: 'v1', type: 'turn_verification', sessionId: 's', seq: 1, timestamp: AT,
    payload: { schemaVersion: 1, turnId: 'turn', phase: 'exception', changes: [{ path: 'not-for-export' }],
      verification: { state: 'cancelled', attemptId: 'attempt', remainingRuns: 0 } },
  }], { agentId: 'urn:agent:test', agentVersion: '1', principal: 'alice', trustLevel: 'L1', now: new Date(AAT_CLOSE) });
  const record = records.find(item => item.actionDetail['event'] === 'turn_verification');
  assert.equal(record?.outcome, 'failure');
  assert.equal(record?.actionDetail['attempt_id'], 'attempt');
  assert.equal(record?.actionDetail['remaining_runs'], 0);
  assert.equal(JSON.stringify(records).includes('not-for-export'), false);
});
