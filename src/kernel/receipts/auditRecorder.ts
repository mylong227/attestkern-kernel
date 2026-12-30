import { createHash } from 'node:crypto';
import type { AuditEventPayload } from '../../contracts/ports/receipts/auditRecord/auditEventPayload.ts';
import type { AuditEventSink } from '../../contracts/ports/receipts/auditRecord/auditEventSink.ts';
import type { AuditRecord } from '../../contracts/ports/receipts/auditRecord.ts';
import type { SessionEvent } from '../../contracts/ports/runtime/event/sessionEvent.ts';
import { AuditChainError } from "./auditRecorder/auditChainError.ts";
import { Jcs } from '../../foundation/jcs.ts';
import { PolicySnapshotBuilder } from '../governance/policySnapshotBuilder.ts';
export { AuditChainError } from "./auditRecorder/auditChainError.ts";

/**
 * 审计记录链：把 `AuditRecord` 追加为 `audit` 事件，并维护 `prevHash → hash` 线性链。
 *
 * 为什么链独立于回执链：回执覆盖「动作」，审计记录覆盖「决策/审批/委派/心跳」；
 * 两者互补。审计链只依赖 `AuditEventSink`（窄接口），避免 receipts ↔ core 循环。
 *
 * 失败关闭：`fromSink` 会重放既有 `audit` 事件并逐条复算；任何断链/字段畸形都会抛
 * `AuditChainError`，绝不静默续链。
 */
export class AuditRecorder {
  /** 最后一条审计记录的哈希；null = 链头。 */
  private lastHash: string | null;

  /** 上次同步时 sink 的事件总数（检测 sink 被回滚或被另一个记录器追加）。 */
  private syncedCount: number;

  private constructor(
    private readonly sink: AuditEventSink,
    lastHash: string | null,
    syncedCount: number,
  ) {
    this.lastHash = lastHash;
    this.syncedCount = syncedCount;
  }

  /**
   * 从既有事件流恢复审计链；坏链 fail-closed。
   * @param sink 事件汇（通常是 `SessionRecorder`）。
   * @returns 可继续追加的记录器。
   * @throws AuditChainError 既有审计事件缺字段/哈希不连续。
   */
  public static fromSink(sink: AuditEventSink): AuditRecorder {
    const events = sink.allEvents();
    return new AuditRecorder(sink, AuditRecorder.tailHashOf(events), events.length);
  }

  /**
   * 追加一条审计记录（同步落日志 + 广播）。
   * @param record 审计记录（可选字段必须省略，不能传 undefined）。
   * @returns 实际写入的事件载荷（含 hash）。
   */
  public append(record: AuditRecord): AuditEventPayload {
    this.resyncIfDrifted();
    const prevHash = this.lastHash;
    const hash = AuditRecorder.hashOf(prevHash, record);
    const payload: AuditEventPayload = { record, prevHash, hash };
    this.sink.audit(payload);
    this.lastHash = hash;
    this.syncedCount += 1;
    return payload;
  }

  /**
   * 事件流被截断/被他人追加时，从 sink 重新取链尾。
   *
   * 为什么必须（2026-11-11 审计 P0）：`checkpoint rollback` 会把事件日志截断到检查点
   * （`SessionRecorder.rewindTo`），而本记录器是**每回合构造一次**、缓存在步执行器里的。
   * 回滚后同回合再写任何审计记录（心跳/审批/决策/污点），`prevHash` 仍指向已被截断的
   * 旧链尾 ⇒ 下一次 resume 的 `fromSink` 直接抛 `AUDIT_CHAIN_ERROR`，会话永久不可续跑，
   * 而磁盘上已留下断链存档。
   *
   * 用「事件总数」做漂移探针：正常追加后计数与 sink 一致（O(1) 比较）；回滚使计数变小、
   * 另一记录器追加使其变大，都会触发一次重放（O(n)）。重放仍走完整校验，坏链照旧抛错
   * （**自愈只针对「合法截断」**，不放松任何篡改检测）。
   *
   * 边界：若截断后恰好又被追加了同样多条非审计事件（计数回到原值），本探针会漏检；
   * 那种情况下链仍会在下次 `fromSink` fail-closed（不产生静默通过）。
   * @returns 无返回值。
   */
  private resyncIfDrifted(): void {
    const events = this.sink.allEvents();
    if (events.length === this.syncedCount) return;
    this.lastHash = AuditRecorder.tailHashOf(events);
    this.syncedCount = events.length;
  }

  /**
   * 读取会话内全部审计载荷（按事件顺序）。
   * @returns 审计载荷数组。
   */
  public records(): readonly AuditEventPayload[] {
    const out: AuditEventPayload[] = [];
    for (const event of this.sink.allEvents()) {
      if (event.type === 'audit') out.push(AuditRecorder.payloadOf(event));
    }
    return out;
  }

  /**
   * 重放事件流取链尾哈希（逐条复算，坏链即抛）。
   * @param events 事件流（按序）。
   * @returns 链尾哈希；无审计事件时为 null。
   * @throws AuditChainError 缺字段或哈希不连续。
   */
  private static tailHashOf(events: readonly SessionEvent[]): string | null {
    let lastHash: string | null = null;
    for (const event of events) {
      if (event.type !== 'audit') continue;
      const payload = AuditRecorder.payloadOf(event);
      if (payload.prevHash !== lastHash) {
        throw new AuditChainError(
          `audit chain prevHash mismatch at ${event.id}: expected ${String(lastHash)}, got ${String(payload.prevHash)}`,
        );
      }
      const expected = AuditRecorder.hashOf(payload.prevHash, payload.record);
      if (payload.hash !== expected) {
        throw new AuditChainError(
          `audit chain hash mismatch at ${event.id}: expected ${expected}, got ${payload.hash}`,
        );
      }
      lastHash = payload.hash;
    }
    return lastHash;
  }

  /**
   * 链哈希：`SHA-256(JCS({ prevHash, record }))`。
   * @param prevHash 前序哈希（链头 null）。
   * @param record 审计记录。
   * @returns 小写十六进制哈希。
   */
  public static hashOf(prevHash: string | null, record: AuditRecord): string {
    if (record.kind === 'policy_snapshot') PolicySnapshotBuilder.originOf(record.snapshot);
    return createHash('sha256')
      .update(Jcs.serialize({ prevHash, record }), 'utf8')
      .digest('hex');
  }

  /**
   * 解析 `audit` 事件载荷；畸形即抛（不把坏数据带进链）。
   * @param event 事件。
   * @returns 审计载荷。
   */
  private static payloadOf(event: SessionEvent): AuditEventPayload {
    const payload = event.payload as {
      record?: unknown;
      prevHash?: unknown;
      hash?: unknown;
    };
    if (
      typeof payload !== 'object' ||
      payload === null ||
      typeof payload.record !== 'object' ||
      payload.record === null ||
      (payload.prevHash !== null && typeof payload.prevHash !== 'string') ||
      typeof payload.hash !== 'string'
    ) {
      throw new AuditChainError(`malformed audit payload at ${event.id}`);
    }
    return {
      record: payload.record as AuditRecord,
      prevHash: payload.prevHash,
      hash: payload.hash,
    };
  }
}
