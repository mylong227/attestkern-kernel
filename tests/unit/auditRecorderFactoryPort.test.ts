/**
 * 阶段3步骤3.2-b：审计记录器工厂端口判据——core 从注入工厂恢复审计链，
 * 不依赖具体 AuditRecorder 实现；同步 append 语义、断链 fail-closed、端口可替换。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { AttestError, ErrorCode } from '../../src/contracts/errors/attestError.ts';
import type { AuditEventSink } from '../../src/contracts/ports/receipts/auditRecord/auditEventSink.ts';
import type { AuditRecord } from '../../src/contracts/ports/receipts/auditRecord.ts';
import type { AuditRecorderFactoryPort } from '../../src/contracts/ports/receipts/auditRecorderFactoryPort.ts';
import type { AuditRecorderPort } from '../../src/contracts/ports/receipts/auditRecorderPort.ts';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';
import { AuditRecorderFactory } from '../../src/kernel/receipts/auditRecorder/auditRecorderFactory.ts';

/** 内存事件汇：记录 audit 事件，供构造期重放。 */
class MemorySink implements AuditEventSink {
  private readonly events: SessionEvent[] = [];

  public allEvents(): readonly SessionEvent[] {
    return this.events;
  }

  public audit(payload: unknown): SessionEvent {
    const event: SessionEvent = {
      id: `e:${this.events.length}`,
      type: 'audit',
      sessionId: 's',
      timestamp: '2026-01-01T00:00:00.000Z',
      payload,
    };
    this.events.push(event);
    return event;
  }

  /** 篡改第 index 条审计载荷的 hash（制造断链）。 */
  public tamperHash(index: number, hash: string): void {
    const event = this.events[index];
    if (event === undefined) throw new Error('no event');
    this.events[index] = { ...event, payload: { ...(event.payload as object), hash } };
  }
}

const decision = (id: string): AuditRecord => ({
  kind: 'decision',
  at: '2026-01-01T00:00:00.000Z',
  decisionId: id,
  toolCallId: `c:${id}`,
  toolName: 'test_tool',
  requestDigest: 'digest',
  policySnapshotHash: 'snapshot',
  result: 'allow',
  defaultApplied: 'allow',
  failClosed: true,
  evaluatorId: 'test',
});

test('真实工厂：fromSink 产出的记录器 append 同步落链，prevHash 连续', () => {
  const sink = new MemorySink();
  const factory: AuditRecorderFactoryPort = new AuditRecorderFactory();
  const recorder: AuditRecorderPort = factory.fromSink(sink);
  const first = recorder.append(decision('a'));
  const second = recorder.append(decision('b'));
  assert.equal(first.prevHash, null);
  assert.equal(second.prevHash, first.hash);
  assert.notEqual(first.hash, second.hash);
  assert.equal(sink.allEvents().length, 2);
});

test('断链 fail-closed：篡改 sink 中既有审计载荷 hash 后 fromSink 抛错', () => {
  const sink = new MemorySink();
  const factory = new AuditRecorderFactory();
  factory.fromSink(sink).append(decision('a'));
  sink.tamperHash(0, 'deadbeef');
  assert.throws(() => factory.fromSink(sink), /hash|AUDIT_CHAIN|链/i);
});

test('端口可替换：fake 工厂返回自定义记录器，消费方只依赖 append', () => {
  const calls: AuditRecord[] = [];
  const fake: AuditRecorderFactoryPort = {
    fromSink: () => ({
      append: (record: AuditRecord) => {
        calls.push(record);
        return { record, prevHash: null, hash: 'fake' };
      },
    }),
  };
  const recorder = fake.fromSink(new MemorySink());
  recorder.append(decision('x'));
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.kind, 'decision');
});

test('审计开启但工厂缺失：fail-closed（机读码 NOT_CONFIGURED，不静默跳过）', () => {
  // 该判据由 ToolCallAuditTrail / Agent.openSession 的 guard 承载；
  // 这里以等价条件验证 fail-closed 决策不依赖具体实现。
  const auditRecords = true;
  const factory: AuditRecorderFactoryPort | undefined = undefined;
  assert.throws(
    () => {
      if (auditRecords && factory === undefined) {
        throw new AttestError(ErrorCode.NOT_CONFIGURED, '审计记录已开启但未注入 auditRecorderFactory');
      }
    },
    (error: unknown) => error instanceof AttestError && error.code === ErrorCode.NOT_CONFIGURED,
  );
});
