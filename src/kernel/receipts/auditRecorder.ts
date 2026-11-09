import { createHash } from 'node:crypto';
import { Jcs } from './jcs.ts';
import type {
  AuditEventPayload,
  AuditEventSink,
  AuditRecord,
} from '../../contracts/ports/receipts/auditRecord.ts';
import type { SessionEvent } from '../../contracts/ports/runtime/event.ts';

/** 审计链断裂（构造期复核失败）；问题码供上层 fail-closed 归类。 */
export class AuditChainError extends Error {
  public readonly code = 'AUDIT_CHAIN_BROKEN';

  /**
   * @param detail 可读细节（哪条记录、期望/实际哈希）。
   */
  public constructor(detail: string) {
    super(detail);
    this.name = 'AuditChainError';
  }
}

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

  private constructor(
    private readonly sink: AuditEventSink,
    lastHash: string | null,
  ) {
    this.lastHash = lastHash;
  }

  /**
   * 从既有事件流恢复审计链；坏链 fail-closed。
   * @param sink 事件汇（通常是 `SessionRecorder`）。
   * @returns 可继续追加的记录器。
   * @throws AuditChainError 既有审计事件缺字段/哈希不连续。
   */
  public static fromSink(sink: AuditEventSink): AuditRecorder {
    let lastHash: string | null = null;
    for (const event of sink.allEvents()) {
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
    return new AuditRecorder(sink, lastHash);
  }

  /**
   * 追加一条审计记录（同步落日志 + 广播）。
   * @param record 审计记录（可选字段必须省略，不能传 undefined）。
   * @returns 实际写入的事件载荷（含 hash）。
   */
  public append(record: AuditRecord): AuditEventPayload {
    const prevHash = this.lastHash;
    const hash = AuditRecorder.hashOf(prevHash, record);
    const payload: AuditEventPayload = { record, prevHash, hash };
    this.sink.audit(payload);
    this.lastHash = hash;
    return payload;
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
   * 链哈希：`SHA-256(JCS({ prevHash, record }))`。
   * @param prevHash 前序哈希（链头 null）。
   * @param record 审计记录。
   * @returns 小写十六进制哈希。
   */
  public static hashOf(prevHash: string | null, record: AuditRecord): string {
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
