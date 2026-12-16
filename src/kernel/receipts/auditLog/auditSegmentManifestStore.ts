import { existsSync, writeFileSync } from 'node:fs';
import { readFileSync } from 'node:fs';
import { AttestError, ErrorCode } from '../../../contracts/errors/attestError.ts';
import { AtomicFileWriter } from '../../util/concurrency/atomicFileWriter.ts';
import { Shape } from '../../util/shapeGuard/shape.ts';
import type { AuditSegment } from './auditSegment.ts';
import type { AuditSegmentManifest } from './auditSegmentManifest.ts';

const HASH = /^[a-f0-9]{64}$/u;
const SEGMENT_SHAPE = Shape.objectOf({
  index: Shape.isNonNegativeInt,
  file: Shape.isString,
  firstSeq: Shape.isNonNegativeInt,
  lastSeq: Shape.isNonNegativeInt,
  firstPrev: Shape.isString,
  lastHash: Shape.isString,
  size: Shape.isNonNegativeInt,
});
const MANIFEST_SHAPE = Shape.objectOf({
  version: Shape.literal(1),
  segments: Shape.arrayOf(SEGMENT_SHAPE),
});

/** 分段清单的读写、路径推导与崩溃中断恢复。 */
export class AuditSegmentManifestStore {
  private static readonly EMPTY: AuditSegmentManifest = { version: 1, segments: [] };

  public constructor(
    private readonly target: string,
    private readonly durable: boolean,
  ) {}

  /** 清单路径。 */
  public get path(): string { return `${this.target}.manifest.json`; }

  /** 第 index 段（从 1 起）的日志文件路径。 */
  public segmentPath(index: number): string {
    return `${this.target}.${String(index).padStart(6, '0')}.log`;
  }

  /** 读取清单；不存在返回空清单，损坏 fail-closed。 */
  public read(): AuditSegmentManifest {
    if (!existsSync(this.path)) return AuditSegmentManifestStore.EMPTY;
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(this.path, 'utf8'));
    } catch {
      throw new AttestError(ErrorCode.STORAGE_CORRUPT, '审计分段清单不可解析');
    }
    if (!MANIFEST_SHAPE(raw)) {
      throw new AttestError(ErrorCode.STORAGE_CORRUPT, '审计分段清单字段非法');
    }
    const manifest = raw as AuditSegmentManifest;
    if (!manifest.segments.every((s) => HASH.test(s.firstPrev) && HASH.test(s.lastHash))) {
      throw new AttestError(ErrorCode.STORAGE_CORRUPT, '审计分段清单链锚非法');
    }
    for (let i = 0; i < manifest.segments.length; i += 1) {
      const segment = manifest.segments[i]!;
      if (segment.index !== i + 1 || segment.firstSeq < 1 || segment.lastSeq < segment.firstSeq) {
        throw new AttestError(ErrorCode.STORAGE_CORRUPT, '审计分段清单序号不连续');
      }
      if (segment.file !== this.segmentPath(segment.index)) {
        throw new AttestError(ErrorCode.STORAGE_CORRUPT, '审计分段清单文件路径与序号不匹配');
      }
      if (i > 0 && (segment.firstSeq !== manifest.segments[i - 1]!.lastSeq + 1 ||
          segment.firstPrev !== manifest.segments[i - 1]!.lastHash)) {
        throw new AttestError(ErrorCode.STORAGE_CORRUPT, '审计分段清单跨段链断裂');
      }
    }
    return manifest;
  }

  /** 原子写入清单，可注入 fencing 钩子。 */
  public write(manifest: AuditSegmentManifest, guard?: () => void): void {
    AtomicFileWriter.writeSync(this.path, JSON.stringify(manifest), {
      durable: this.durable,
      ...(guard === undefined ? {} : { beforeRenameAttempt: guard }),
    });
  }

  /**
   * 崩溃恢复：清单先于 rename 落盘，因此可能出现的中断点是
   * (a) 清单已追加但 rename 未执行：活动文件仍是待封存段，补做 rename；
   * (b) rename 已完成但新活动文件/链头未建立：补建空活动文件，链头由清单末段给出。
   * @returns 是否发生了恢复动作（用于调用方决定是否重读状态）。
   */
  public recover(writeHead: (seq: number, prev: string) => void, guard: () => void): boolean {
    const manifest = this.read();
    const last = manifest.segments.at(-1);
    if (last === undefined) return false;
    let recovered = false;
    if (!existsSync(last.file) && existsSync(this.target)) {
      guard();
      AtomicFileWriter.renamePathSync(this.target, last.file, guard);
      recovered = true;
    }
    if (!existsSync(this.target)) {
      guard();
      writeFileSync(this.target, '', { flag: 'wx' });
      writeHead(last.lastSeq, last.lastHash);
      recovered = true;
    }
    return recovered;
  }

  /** 封存当前活动文件：写入清单边界并 rename；返回新增段。 */
  public seal(
    firstSeq: number,
    lastSeq: number,
    firstPrev: string,
    lastHash: string,
    size: number,
    guard: () => void,
  ): AuditSegment {
    const manifest = this.read();
    const index = manifest.segments.length + 1;
    const segment: AuditSegment = {
      index,
      file: this.segmentPath(index),
      firstSeq,
      lastSeq,
      firstPrev,
      lastHash,
      size,
    };
    guard();
    this.write({ version: 1, segments: [...manifest.segments, segment] }, guard);
    guard();
    AtomicFileWriter.renamePathSync(this.target, segment.file, guard);
    return segment;
  }

  /** 全部已封存段路径（按链序）。 */
  public sealedFiles(): readonly string[] {
    return this.read().segments.map((segment) => segment.file);
  }
}
