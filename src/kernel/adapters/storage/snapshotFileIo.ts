import { mkdir, readFile, stat as statFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { FileSnapshot } from '../../../contracts/ports/tool/workspaceSnapshot/fileSnapshot.ts';
import { AtomicFileWriter } from '../../util/api/fileAccess.ts';
import { ErrorMessage } from '../../../foundation/errorMessage.ts';
import { Shape } from '../../../foundation/shape/shape.ts';
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';

/**
 * SnapshotFileIo —— 工作区文件快照的落盘/读回（原子写 + 读侧 fail-closed 归因）。
 */
export class SnapshotFileIo {
  public constructor(
    private readonly files: {
      readonly stat: (path: string) => Promise<{ readonly size: number }>;
      readonly read: (path: string) => Promise<string>;
      readonly mkdir: (path: string) => Promise<void>;
      readonly write: typeof AtomicFileWriter.write;
    },
  ) {}

  private readonly snapshotShape = Shape.objectOf({
    root: Shape.isString,
    entries: Shape.arrayOf(Shape.objectOf({
      relPath: Shape.isString,
      content: Shape.nullable(Shape.isString),
      encoding: Shape.optional(Shape.literal('utf8', 'base64')),
      skipped: Shape.optional(Shape.isBoolean),
      skipReason: Shape.optional(Shape.isString),
    })),
  });

  public isSnapshot(value: unknown): value is FileSnapshot {
    return this.snapshotShape(value);
  }
  /** 单快照文件读取上界（写侧预算 256 MiB/会话，读侧同口径 fail-closed）。 */
  private readonly MAX_SNAPSHOT_BYTES = 256 * 1024 * 1024;

  /** 机读码：快照文件存在但不是完整快照（半截 JSON / 形状不符）。 */
  private readonly CORRUPT_CODE = 'checkpoint.snapshot.corrupt';

  /**
   * 从磁盘读取已保存的快照 JSON。
   * 2026-11-11 审计 P2：读前 stat 判上界（与 view_image / LSP 同款）——
   * 异常膨胀的自产快照不再整读进内存。
   *
   * 2026-12-12 CR R4/p12-3：坏 JSON 收敛为 `STORAGE_CORRUPT` + 机读码，不再把裸
   * `SyntaxError`（"Unexpected end of JSON input"）原样吐给工具——那是**实现细节外泄**，
   * 调用方/模型拿不到「该检查点的文件影像坏了、事件回滚仍可用」这个可行动结论。
   * @param path 快照文件路径。
   * @returns 快照。
   * @throws AttestError 超上界（LIMIT_EXCEEDED）/ 非法形状或半截 JSON（STORAGE_CORRUPT）。
   */
  public async readSnapshotFile(path: string): Promise<FileSnapshot> {
    const stat = await this.files.stat(path);
    if (stat.size > this.MAX_SNAPSHOT_BYTES) {
      throw new AttestError(ErrorCode.LIMIT_EXCEEDED,
        `快照文件超过读取上界（${String(stat.size)} 字节）——异常膨胀的快照拒绝整读`,
      );
    }
    const raw = await this.files.read(path);
    let snapshot: unknown;
    try {
      snapshot = JSON.parse(raw);
    } catch (error) {
      throw new AttestError(ErrorCode.STORAGE_CORRUPT,
        `检查点文件快照损坏（[${this.CORRUPT_CODE}]）：${path} 不是完整 JSON（${ErrorMessage.of(error)}）；` +
          `该检查点的文件影像不可用（事件回滚不受影响），请重新打点或删除该快照文件`,
        { cause: error },
      );
    }
    if (!this.isSnapshot(snapshot)) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, '无效的工作区文件快照');
    }
    return snapshot;
  }

  /**
   * 将快照写入磁盘 JSON（**原子**：同目录临时文件 + rename + fsync）。
   *
   * 为什么不能直接 `writeFile(target)`（R4/p12-3）：它先截断再写。进程在写快照中途被
   * 杀 / 磁盘写满时，`<label>.files.json` 是零长或半截 JSON，而索引仍声称该检查点有文件
   * 快照 ⇒ rollback 在 apply 之前读它就抛裸 `SyntaxError`，整个检查点（连事件回滚）
   * 永久不可回滚。原子写让读者永远看到「旧完整内容」或「新完整内容」。
   * @param path 目标路径。
   * @param snapshot 快照内容。
   * @returns 写入完成（rename 已落地，durable 已 fsync）。
   */
  public async writeSnapshotFile(path: string, snapshot: FileSnapshot): Promise<void> {
    await this.files.mkdir(dirname(path));
    await this.files.write(path, JSON.stringify(snapshot), { mode: 0o600, durable: true });
  }
}

export const snapshotFileIo = new SnapshotFileIo({
  stat: statFile,
  read: (path) => readFile(path, 'utf8'),
  mkdir: async (path) => { await mkdir(path, { recursive: true }); },
  write: (path, data, options) => AtomicFileWriter.write(path, data, options),
});
