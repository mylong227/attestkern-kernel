import { SessionEventValidator } from './sessionEventValidator.ts';
import type { StoragePort } from '../../../contracts/ports/memory/storage/storagePort.ts';
import type { TextCodec } from '../../../contracts/ports/memory/textCodec.ts';
import type { SessionEvent } from '../../../contracts/ports/runtime/event/sessionEvent.ts';
import { Jcs } from '../../../foundation/jcs.ts';
import { Shape } from '../../../foundation/shape/shape.ts';
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';

/** Encrypts event payloads while retaining the backend's concurrency contract. */
export class EncryptedStorage implements StoragePort {
  public readonly name: string;
  public readonly location?: string;
  public readonly atomicAppend: boolean;
  public readonly reserveCreation?: NonNullable<StoragePort['reserveCreation']>;
  public readonly withSessionLock?: <T>(sessionId: string, operation: () => Promise<T>) => Promise<T>;
  private static readonly envelope = Shape.objectOf({
    format: Shape.literal('encrypted-session/v1', 'encrypted-checkpoint/v1'), ciphertext: Shape.isString,
  });
  private static readonly checkpoint = Shape.objectOf({
    key: Shape.isString, event: SessionEventValidator.isEvent,
  });

  public constructor(
    private readonly storage: StoragePort,
    private readonly codec: TextCodec,
    private readonly allowLegacyPlaintext = false,
  ) {
    this.name = `encrypted-${storage.name}`;
    if (storage.reserveCreation) this.reserveCreation = storage.reserveCreation.bind(storage);
    if (storage.location !== undefined) this.location = storage.location;
    this.atomicAppend = storage.atomicAppend === true && storage.withSessionLock !== undefined;
    if (storage.withSessionLock !== undefined) {
      this.withSessionLock = (sessionId, operation) => storage.withSessionLock!(sessionId, operation);
    }
  }

  public get journalCodec(): TextCodec {
    return this.codec;
  }

  public async save(sessionId: string, events: readonly SessionEvent[]): Promise<void> {
    await this.storage.save(sessionId, events.map((event) => this.seal(event, sessionId)));
  }

  public async load(sessionId: string): Promise<readonly SessionEvent[]> {
    return (await this.storage.load(sessionId)).map((event) => this.open(event, sessionId));
  }

  public async append(sessionId: string, events: readonly SessionEvent[], fromCount: number): Promise<void> {
    const runLocked = this.withSessionLock;
    if (!this.atomicAppend || this.storage.append === undefined || runLocked === undefined) {
      throw new AttestError(ErrorCode.NOT_CONFIGURED, '加密存储追加需要原子追加和会话独占锁');
    }
    await runLocked(sessionId, async () => {
      const prefix = await this.storage.load(sessionId);
      if (prefix.length !== fromCount || prefix.some((event, index) =>
        Jcs.serialize(this.open(event, sessionId)) !== Jcs.serialize(events[index]))) {
        throw new AttestError(ErrorCode.CONFLICT, '加密存储追加前缀冲突');
      }
      await this.storage.append!(sessionId, [
        ...prefix, ...events.slice(fromCount).map((event) => this.seal(event, sessionId)),
      ], fromCount);
    });
  }

  public async listSessions(): Promise<readonly string[]> {
    return this.storage.listSessions?.() ?? [];
  }

  /**
   * 转发旁路摘要（2026-12-12 CR2 M20）：写入前按同一加密口径封装事件。
   *
   * 旧实现不转发 ⇒ 「加密 + 有摘要能力的后端」永远写不出摘要（优化静默失效）。
   * 内层未实现时为 no-op（端口契约允许）。
   * @param sessionId 会话标识。
   * @param events 该会话完整事件列表。
   * @returns 无返回值。
   */
  public async writeSummary(sessionId: string, events: readonly SessionEvent[]): Promise<void> {
    await this.storage.writeSummary?.(sessionId, events.map((event) => this.seal(event, sessionId)));
  }

  /**
   * 释放后端句柄：转发给被包装的存储（2026-12-12 CR 现状复核）。
   *
   * `StoragePort.close` 是契约的一部分；包装层不转发会让「加密 + SQLite」的句柄永远无法关闭
   * （宿主按端口调用 `close` 时拿到的是 undefined）。内层无 close 时为 no-op（幂等）。
   * @returns 无返回值。
   */
  public close(): void {
    this.storage.close?.();
  }

  /** 合成记录键也要进入认证内容，读取后才还原所属会话。 */
  private static owner(key: string): string {
    return /^(?:checkpoint:([A-Za-z0-9_-]{1,64}):[A-Za-z0-9_-]{1,64}(?::next)?|checkpoint_index:([A-Za-z0-9_-]{1,64}))$/u
      .exec(key)?.slice(1).find((id) => id !== undefined) ?? key;
  }

  /** 验证事件的明文结构只存在于认证内容中。外层使用可存放密文信封的通用类型。 */
  private static envelopeType(event: SessionEvent): SessionEvent['type'] {
    return event.type === 'turn_verification' ? 'system' : event.type;
  }

  private seal(event: SessionEvent, sessionId: string): SessionEvent {
    if (!SessionEventValidator.isEvent(event) || event.sessionId !== EncryptedStorage.owner(sessionId) || event.payload === undefined) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, "加密事件形状或会话归属无效");
    }
    const synthetic = event.sessionId !== sessionId;
    const record = synthetic ? { key: sessionId, event } : event;
    return { ...event, sessionId, type: EncryptedStorage.envelopeType(event), payload: {
      format: synthetic ? 'encrypted-checkpoint/v1' : 'encrypted-session/v1',
      ciphertext: this.codec.encode(JSON.stringify(record)),
    } };
  }

  private open(event: SessionEvent, sessionId: string): SessionEvent {
    const owner = EncryptedStorage.owner(sessionId);
    if (!EncryptedStorage.envelope(event.payload)) {
      if (this.allowLegacyPlaintext && event.sessionId === owner) return event;
      throw new AttestError(ErrorCode.NOT_CONFIGURED, '加密存储遇到明文事件，需要显式启用旧数据迁移');
    }
    const synthetic = owner !== sessionId;
    if (event.sessionId !== sessionId || synthetic !== (event.payload.format === 'encrypted-checkpoint/v1')) {
      throw new AttestError(ErrorCode.INTERNAL_ERROR, "加密事件会话归属不符");
    }
    const record: unknown = JSON.parse(this.codec.decode(event.payload.ciphertext));
    const decoded = !synthetic ? record :
      EncryptedStorage.checkpoint(record) && record.key === sessionId ? record.event : undefined;
    if (!SessionEventValidator.isEvent(decoded) || decoded.id !== event.id ||
        decoded.sessionId !== owner || (decoded.type !== event.type && EncryptedStorage.envelopeType(decoded) !== event.type) ||
        decoded.timestamp !== event.timestamp || decoded.seq !== event.seq) {
      throw new AttestError(ErrorCode.INTERNAL_ERROR, "加密事件元数据与认证内容不符");
    }
    return decoded;
  }
}
