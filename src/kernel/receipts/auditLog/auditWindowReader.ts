import type { AuditEvent } from '../../../contracts/ports/server/auditEvent.ts';
import { Shape } from '../../../foundation/shape/shape.ts';
import { DurableJsonlAppender } from '../../util/api/jsonl.ts';
import type { AuditSegmentManifestStore } from './auditSegmentManifestStore.ts';
import type { AuditWindow } from './auditWindow.ts';
import { JsonlTailScanner } from './jsonlTailScanner.ts';

/** 按链序读取审计窗口，保留坏行、墓碑和残行供调用方裁决。 */
export class AuditWindowReader {
  private static readonly EVENT_SHAPE = Shape.objectOf({
    type: Shape.isString,
    ts: Shape.optional(Shape.isString),
    sessionId: Shape.optional(Shape.isString),
    actor: Shape.optional(Shape.isString),
    seq: Shape.optional(Shape.isNonNegativeInt),
    prev: Shape.optional(Shape.isString),
    hash: Shape.optional(Shape.isString),
  });

  private readonly scanner: JsonlTailScanner;

  public constructor(
    private readonly target: string | undefined,
    private readonly maxReadBytes: number,
    private readonly files: Pick<typeof import('node:fs'), 'existsSync' | 'statSync' | 'openSync' | 'readSync' | 'closeSync'>,
  ) {
    this.scanner = new JsonlTailScanner({
      open: files.openSync, size: path => files.statSync(path).size, read: files.readSync, close: files.closeSync,
    });
  }

  /** 有界读取窗口；maxBytes 可显式覆盖为整文件用于轮转前全链校验。 */
  public readWindow(maxBytes = this.maxReadBytes): AuditWindow {
    if (this.target === undefined || !this.files.existsSync(this.target)) {
      return { events: [], truncated: false, malformed: 0, tombstones: 0, unterminated: false };
    }
    return this.readWindowOf(this.target, maxBytes);
  }

  /** 单文件窗口解析（活动文件与已封存段共用）。 */
  public readWindowOf(path: string, maxBytes: number): AuditWindow {
    const events: AuditEvent[] = [];
    let malformed = 0;
    let tombstones = 0;
    const scanned = this.scanner.scanEach(path, maxBytes, (raw) => {
      const line = raw.trim();
      if (line === '') return;
      if (DurableJsonlAppender.isTombstone(line)) {
        tombstones += 1;
        return;
      }
      try {
        const parsed: unknown = JSON.parse(line);
        if (!AuditWindowReader.EVENT_SHAPE(parsed)) {
          malformed += 1;
          return;
        }
        events.push(parsed as AuditEvent);
      } catch {
        malformed += 1;
      }
    });
    if (scanned.unterminated) malformed += 1;
    return { events, ...scanned, malformed, tombstones };
  }

  /** 分段模式下按链序拼接全部已封存段与当前活动窗口。 */
  public readAllWindow(segments: Pick<AuditSegmentManifestStore, 'sealedFiles'> | undefined): AuditWindow {
    // 分段模式的活动文件必须整文件读取：尾部截断会把当前段的开头事件漏掉，
    // 造成跨段链在首个活动事件处假断裂。
    const activeSize = this.target !== undefined && this.files.existsSync(this.target) ? this.files.statSync(this.target).size : 0;
    const active = segments === undefined
      ? this.readWindow()
      : activeSize === 0
        ? { events: [], truncated: false, malformed: 0, tombstones: 0, unterminated: false }
        : this.readWindowOf(this.target!, activeSize);
    if (segments === undefined) return active;
    const events: AuditEvent[] = [];
    let malformed = active.malformed;
    let tombstones = active.tombstones;
    for (const file of segments.sealedFiles()) {
      if (!this.files.existsSync(file)) {
        malformed += 1;
        continue;
      }
      const window = this.readWindowOf(file, this.files.statSync(file).size);
      events.push(...window.events);
      malformed += window.malformed;
      tombstones += window.tombstones;
    }
    events.push(...active.events);
    return {
      events,
      truncated: active.truncated,
      unterminated: active.unterminated,
      malformed,
      tombstones,
    };
  }
}
