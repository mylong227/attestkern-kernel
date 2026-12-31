import { createHash } from 'node:crypto';
import { AttestError, ErrorCode } from '../../../contracts/errors/attestError.ts';
import { COMPACTION_MARKER } from '../../../contracts/ports/context/compactionMarker.ts';
import type { ForkPoint } from '../../../contracts/ports/runtime/agent/forkPoint.ts';
import type { OrganizationPolicyReference } from '../../../contracts/ports/security/authzen/organizationPolicyReference.ts';
import { SessionView } from '../../../contracts/ports/runtime/agent/sessionView.ts';
import { HistoryBranch } from '../../../foundation/historyBranch.ts';
import { RunManifestBuilder } from '../runManifestBuilder.ts';
import type { SessionEvent } from '../../../contracts/ports/runtime/event/sessionEvent.ts';
import { Jcs } from '../../../foundation/jcs.ts';
import { Shape } from '../../../foundation/shape/shape.ts';
import { ToolCallPairs } from '../toolCallPairs.ts';
import { InterruptedToolCalls } from '../interruptedToolCalls.ts';
import { TurnStopReason } from '../turnRunner/turnOutcome.ts';

/** 从一份已提交的会话历史确定可分叉前缀。只接受可证明完整的回合，不推测文本消息是否为终态。 */
export class SessionFork {
  private readonly boundaries = new Map<number, { point: ForkPoint; size: number }>();

  public constructor(private readonly sourceSessionId: string, private readonly history: readonly SessionEvent[]) {
    const seen = new Set<string>();
    const digest = createHash('sha256');
    let previous: number | undefined;
    let start = 0;
    for (const [index, event] of history.entries()) {
      if (event.sessionId !== sourceSessionId || !event.id || seen.has(event.id) ||
          (event.seq !== undefined && (!Number.isSafeInteger(event.seq) || event.seq < 0 ||
            (previous !== undefined && event.seq !== previous + 1)))) {
        throw new AttestError(ErrorCode.STORAGE_CORRUPT, '源历史身份重复、序号不连续或会话不符');
      }
      if (event.seq !== undefined) previous = event.seq;
      seen.add(event.id);
      digest.update(Jcs.serialize(event)).update('\n');
      if (event.seq === undefined || !Number.isSafeInteger(event.seq + 2) || !SessionFork.completed(event)) continue;
      const turn = history.slice(start, index + 1);
      if (!SessionFork.closed(turn)) continue;
      const point = { seq: event.seq, eventId: event.id, prefixDigest: digest.copy().digest('hex') };
      this.boundaries.set(event.seq, { point, size: index + 1 });
      start = index + 1;
    }
  }

  public points(): readonly ForkPoint[] {
    return [...this.boundaries.values()].map(entry => entry.point);
  }

  /** 传统 fork 会立即执行，继承完整可见历史。只改标当前分支的归属记录，保留祖先引用。 */
  public static forExecution(history: readonly SessionEvent[], sourceId: string, sessionId: string): readonly SessionEvent[] {
    if (!HistoryBranch.owner(sourceId, history)) throw new AttestError(ErrorCode.CONFLICT, '缺少原始预算归属');
    return history.map(event => {
      const { payload } = event;
      if (sourceId.startsWith(HistoryBranch.PREFIX) && event.type === 'session_meta' && Shape.isObject(payload) &&
          payload.kind === HistoryBranch.KIND && payload.sessionId === sourceId) {
        return { ...event, sessionId, payload: { ...payload, sessionId } };
      }
      return { ...SessionView.visible(event), sessionId };
    });
  }

  private static completed(event: SessionEvent): boolean {
    const payload = event.payload;
    return event.type === 'turn_verification' && Shape.isObject(payload) && payload['schemaVersion'] === 1 &&
      payload['phase'] === 'returned' && payload['stopReason'] === TurnStopReason.converged;
  }

  private static closed(turn: readonly SessionEvent[]): boolean {
    if (!turn.some(item => item.type === 'user') || InterruptedToolCalls.suspendedRequestsOf(turn).length) return false;
    if (new SessionView(turn[0]!.sessionId, turn).pending.length) return false;
    const pairs = ToolCallPairs.of(turn);
    return pairs.results().length === pairs.calls().length &&
      pairs.calls().length === turn.filter(item => item.type === 'tool_call').length &&
      pairs.pairs().every(({ call, result }) => call.callId && call.occurrences === 1 && result && result.index > call.index);
  }

  /** 失败返回最近可选点，永远不自动改选。 */
  private select(input: ForkPoint) {
    const boundary = this.boundaries.get(input.seq);
    if (!boundary || boundary.point.eventId !== input.eventId || boundary.point.prefixDigest !== input.prefixDigest) {
      const points = this.points();
      const nearest = points.findLast(candidate => candidate.seq <= input.seq) ?? points[0];
      throw new AttestError(ErrorCode.CONFLICT, '所选历史已变化或不是完整回合边界，请重新选择', { cause: { nearest } });
    }
    return boundary;
  }

  /** 保留消息、任务限制与工具配对。仅以不可执行的引用保留父级授权、签证及派生证据。 */
  private static inherit(event: SessionEvent, sessionId: string): SessionEvent {
    const payload = event.payload;
    if (event.type === 'audit' || event.type === 'calibration_units' || event.type === 'effect' ||
        event.type === 'turn_interrupted' || event.type === 'turn_resumed' || event.type === 'turn_verification' ||
        event.type === 'turn_diff' || (event.type === 'system' && Shape.isObject(payload) &&
          typeof payload['content'] === 'string' && payload['content'].startsWith(COMPACTION_MARKER))) {
      return { ...event, sessionId, type: 'session_meta', payload: { inheritedReference: event.type } };
    }
    return { ...event, sessionId };
  }

  public branch(input: ForkPoint, identity: {
    sessionId: string; eventId: string; organization?: OrganizationPolicyReference; timestamp?: string;
  }, revision?: string) {
    const { point, size } = this.select(input);
    RunManifestBuilder.assertOrganization(this.history, identity.organization);
    const budgetOwner = HistoryBranch.owner(this.sourceSessionId, this.history);
    if (!budgetOwner) throw new AttestError(ErrorCode.CONFLICT, '缺少原始预算归属');
    const anchor = this.history[size - 1]!;
    const verification = Shape.isObject(anchor.payload) && anchor.payload['verification'];
    const reference = Shape.isObject(verification) ? verification['revision'] : undefined;
    const workspace = !revision || typeof reference !== 'string' ? 'unknown' : revision === reference ? 'same' : 'different';
    const { sessionId, eventId } = identity;
    if (this.sourceSessionId === sessionId || !Number.isSafeInteger(point.seq + 2) ||
        this.history.some(event => event.id === eventId)) throw new AttestError(ErrorCode.CONFLICT, '分支身份冲突');
    const result = {
      sessionId, sourceSessionId: this.sourceSessionId, point, workspace,
      filesRestored: false, verification: 'stale', budget: 'current', budgetOwner,
      inherited: ['conversation', 'task-constraints', 'tool-pairs'],
      excluded: ['files', 'approvals', 'pending', 'steering', 'receipts', 'verification', 'execution-rights'],
    } as const;
    const events = this.history.slice(0, size).map(event => SessionFork.inherit(event, sessionId));
    events.push({
      type: 'session_meta', id: eventId, sessionId, seq: point.seq + 1, timestamp: identity.timestamp ?? anchor.timestamp,
      payload: { kind: HistoryBranch.KIND, ...result, organization: identity.organization ?? { source: 'local' } },
    });
    return { result, events };
  }
}
