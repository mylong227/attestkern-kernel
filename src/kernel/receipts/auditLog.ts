import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  statSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import type { AuditChainReport } from '../../contracts/ports/server/auditChainReport.ts';
import type { AuditEvent } from '../../contracts/ports/server/auditEvent.ts';
import type { AuditLogOptions } from '../../contracts/ports/server/auditLogOptions.ts';
import { HashChain } from '../util/hashChain.ts';
import { log } from '../util/logger.ts';

/** JSONL 文件审计链：追加写、HMAC/SHA-256 续链、有界窗口复核与 sidecar 快速恢复。 */
export class AuditLog {
  private static readonly SEP = '\u0000';
  private static readonly DEFAULT_MAX_READ_BYTES = 64 * 1024 * 1024;

  private readonly target: string | undefined;
  private readonly hmacKey: string | undefined;
  private readonly durable: boolean;
  private readonly maxReadBytes: number;
  private seq = 0;
  private prev = HashChain.GENESIS;
  private fd: number | undefined;

  /**
   * @param options 目标路径、HMAC 密钥、耐久写入与读取窗口。
   */
  public constructor(options: AuditLogOptions = {}) {
    this.hmacKey = options.hmacKey;
    this.durable = options.durable === true;
    this.maxReadBytes = options.maxReadBytes ?? AuditLog.DEFAULT_MAX_READ_BYTES;
    this.target = options.path ?? (options.dir === undefined ? undefined : join(options.dir, 'audit.log'));
    if (this.target !== undefined) {
      mkdirSync(dirname(this.target), { recursive: true });
      if (!existsSync(this.target)) writeFileSync(this.target, '', { flag: 'a' });
      this.resumeChain();
      this.fd = openSync(this.target, 'a');
    }
  }

  /**
   * 追加一条审计事件。
   * @param entry 待入链事件。
   * @returns 链序号；未配置目标或写失败时为 undefined。
   */
  public record(entry: AuditEvent): number | undefined {
    if (this.target === undefined) return undefined;
    if (this.fd === undefined) {
      log.warn('audit.record.closed', { target: this.target });
      return undefined;
    }
    const ts = entry.ts ?? new Date().toISOString();
    const seq = this.seq + 1;
    const prev = this.prev;
    const hash = HashChain.hash(prev, AuditLog.canonicalOf(ts, entry, seq), AuditLog.SEP, this.hmacKey);
    const line = JSON.stringify({
      ts,
      type: entry.type,
      sessionId: entry.sessionId,
      actor: entry.actor,
      detail: entry.detail,
      seq,
      prev,
      hash,
    });
    try {
      writeSync(this.fd, line + '\n');
    } catch (error) {
      log.warn('audit.record.failed', {
        target: this.target,
        error: error instanceof Error ? error.message : String(error),
      });
      return undefined;
    }
    if (this.durable) {
      try {
        fsyncSync(this.fd);
      } catch {
        // 已写入字节不回滚；后续仍由复核器检出耐久性问题。
      }
    }
    this.seq = seq;
    this.prev = hash;
    return seq;
  }

  /** 关闭文件描述符并尽力写 sidecar。 */
  public close(): void {
    if (this.fd === undefined) return;
    try {
      fsyncSync(this.fd);
    } catch {
      // 关闭前 sync 尽力而为。
    }
    closeSync(this.fd);
    this.fd = undefined;
    this.writeHead();
  }

  /** 读回当前窗口内事件。 */
  public read(): AuditEvent[] {
    return this.readWindow().events;
  }

  /**
   * 校验当前窗口内的哈希链。
   * @returns 完整、不可校验或断裂报告。
   */
  public verify(): AuditChainReport {
    const { events, truncated } = this.readWindow();
    if (events.length === 0) return { ok: true, count: 0 };
    const truncatedMarker = truncated ? { truncated: true as const } : {};
    const hasChain = events.some(
      (event) =>
        typeof event.seq === 'number' &&
        typeof event.prev === 'string' &&
        typeof event.hash === 'string',
    );
    if (!hasChain) {
      return {
        ok: null,
        count: events.length,
        reason: '旧格式日志：未启用哈希链，无法校验完整性（非篡改）',
        ...truncatedMarker,
      };
    }
    const first = events[0];
    const baseSeq = truncated ? (first?.seq ?? 1) : 1;
    let previous = truncated ? (first?.prev ?? HashChain.GENESIS) : HashChain.GENESIS;
    const windowFields = truncated ? { truncated: true as const, firstSeq: baseSeq } : {};
    let report: AuditChainReport = {
      ok: true,
      count: events.length,
      ...windowFields,
    };
    for (let index = 0; index < events.length; index += 1) {
      const event = events[index]!;
      const position = baseSeq + index;
      if (
        typeof event.seq !== 'number' ||
        typeof event.prev !== 'string' ||
        typeof event.hash !== 'string'
      ) {
        report = {
          ok: false,
          count: events.length,
          brokenAt: position,
          reason: `第 ${String(position)} 条缺少链字段`,
          ...windowFields,
        };
        break;
      }
      if (event.seq !== position) {
        report = {
          ok: false,
          count: events.length,
          brokenAt: event.seq,
          reason: `第 ${String(position)} 条 seq=${String(event.seq)} 与位置不符`,
          ...windowFields,
        };
        break;
      }
      if (event.prev !== previous) {
        report = {
          ok: false,
          count: events.length,
          brokenAt: event.seq,
          reason: `第 ${String(event.seq)} 条 prev 与前一条 hash 不匹配`,
          ...windowFields,
        };
        break;
      }
      const expected = HashChain.hash(
        previous,
        AuditLog.canonicalOf(event.ts ?? '', event, event.seq),
        AuditLog.SEP,
        this.hmacKey,
      );
      if (event.hash !== expected) {
        report = {
          ok: false,
          count: events.length,
          brokenAt: event.seq,
          reason: `第 ${String(event.seq)} 条 hash 不匹配`,
          ...windowFields,
        };
        break;
      }
      previous = event.hash;
    }
    return report;
  }

  /** 有界读取窗口。 */
  private readWindow(): { readonly events: AuditEvent[]; readonly truncated: boolean } {
    if (this.target === undefined || !existsSync(this.target)) {
      return { events: [], truncated: false };
    }
    const truncated = statSync(this.target).size > this.maxReadBytes;
    const events: AuditEvent[] = [];
    for (const raw of AuditLog.readCapped(this.target, this.maxReadBytes).split('\n')) {
      const line = raw.trim();
      if (line === '') continue;
      try {
        events.push(JSON.parse(line) as AuditEvent);
      } catch {
        // 坏行跳过；verify 会因缺链字段或后续断链 fail-closed。
      }
    }
    return { events, truncated };
  }

  /** 有界读取文件尾部并丢弃首个半行。 */
  private static readCapped(path: string, maxReadBytes: number): string {
    const size = statSync(path).size;
    if (size <= maxReadBytes) return readFileSync(path, 'utf8');
    const fd = openSync(path, 'r');
    try {
      const buffer = Buffer.alloc(maxReadBytes);
      readSync(fd, buffer, 0, maxReadBytes, size - maxReadBytes);
      const text = buffer.toString('utf8');
      const newline = text.indexOf('\n');
      return newline >= 0 ? text.slice(newline + 1) : '';
    } finally {
      closeSync(fd);
    }
  }

  /** 写 sidecar 链头。 */
  private writeHead(): void {
    if (this.target === undefined || !existsSync(this.target)) return;
    try {
      const headPath = `${this.target}.head.json`;
      const temporary = `${headPath}.tmp`;
      const size = statSync(this.target).size;
      writeFileSync(temporary, JSON.stringify({ seq: this.seq, prev: this.prev, size }), 'utf8');
      renameSync(temporary, headPath);
    } catch (error) {
      log.debug('audit.head.write_failed', {
        error: String(error),
      });
    }
  }

  /** 尝试从 sidecar 恢复。 */
  private tryResumeFromHead(): boolean {
    const target = this.target!;
    const headPath = `${target}.head.json`;
    if (!existsSync(headPath)) return false;
    try {
      const raw = JSON.parse(readFileSync(headPath, 'utf8')) as {
        seq?: unknown;
        prev?: unknown;
        size?: unknown;
      };
      if (
        typeof raw.seq !== 'number' ||
        !Number.isInteger(raw.seq) ||
        raw.seq < 0 ||
        typeof raw.prev !== 'string' ||
        typeof raw.size !== 'number' ||
        raw.size !== statSync(target).size
      ) {
        return false;
      }
      this.seq = raw.seq;
      this.prev = raw.prev;
      return true;
    } catch {
      return false;
    }
  }

  /** 从日志尾部恢复链状态。 */
  private resumeChain(): void {
    if (this.tryResumeFromHead()) return;
    const last = this.read().at(-1);
    if (typeof last?.seq === 'number' && typeof last.hash === 'string') {
      this.seq = last.seq;
      this.prev = last.hash;
    }
  }

  /** 稳定规范化正文。 */
  private static canonicalOf(ts: string, entry: AuditEvent, seq: number): string {
    return JSON.stringify({
      ts,
      type: entry.type,
      sessionId: entry.sessionId,
      actor: entry.actor,
      detail: entry.detail,
      seq,
    });
  }
}
