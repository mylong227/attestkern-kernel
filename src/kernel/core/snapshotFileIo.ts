import { mkdir,readFile,stat as statFile,writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { FileSnapshot } from '../../contracts/ports/tool/workspaceSnapshot.ts';
import { Shape } from '../util/shapeGuard.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/**
 * SnapshotFileIo —— 由本文件原顶层函数归并而来（每个方法对应一个原函数，语义与签名逐字保留）。
 */
export class SnapshotFileIo {
  private static readonly snapshotShape = Shape.objectOf({
    root: Shape.isString,
    entries: Shape.arrayOf(Shape.objectOf({
      relPath: Shape.isString,
      content: Shape.nullable(Shape.isString),
      encoding: Shape.optional(Shape.literal('utf8', 'base64')),
      skipped: Shape.optional(Shape.isBoolean),
      skipReason: Shape.optional(Shape.isString),
    })),
  });

  public static isSnapshot(value: unknown): value is FileSnapshot {
    return SnapshotFileIo.snapshotShape(value);
  }
  /** 单快照文件读取上界（写侧预算 256 MiB/会话，读侧同口径 fail-closed）。 */
  private static readonly MAX_SNAPSHOT_BYTES = 256 * 1024 * 1024;

  /**
   * 从磁盘读取已保存的快照 JSON。
   * 2026-11-11 审计 P2：读前 stat 判上界（与 view_image / LSP 同款）——
   * 异常膨胀的自产快照不再整读进内存。
   */
  public static async readSnapshotFile(path: string): Promise<FileSnapshot> {
    const stat = await statFile(path);
    if (stat.size > SnapshotFileIo.MAX_SNAPSHOT_BYTES) {
      throw new AttestError(ErrorCode.LIMIT_EXCEEDED, 
        `快照文件超过读取上界（${String(stat.size)} 字节）——异常膨胀的快照拒绝整读`,
      );
    }
    const raw = await readFile(path, 'utf8');
    const snapshot: unknown = JSON.parse(raw);
    if (!SnapshotFileIo.isSnapshot(snapshot)) throw new AttestError(ErrorCode.INVALID_ARGUMENT, '无效的工作区文件快照');
    return snapshot;
  }

  /** 将快照写入磁盘 JSON。 */
  public static async writeSnapshotFile(path: string, snapshot: FileSnapshot): Promise<void> {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify(snapshot), 'utf8');
  }
}

/**
 * 快照文件 IO（core 自有，零适配器依赖）。
 *
 * 从 `adapters/workspace/gitWorkspaceSnapshot.ts` 迁回 core：这两个纯函数只做
 * JSON 文件的读写，与 git 捕获/还原逻辑无关，却被 `CheckpointManager`（core）跨层
 * import，构成 core→adapters 违规。迁回后该依赖方向消除（P1 解耦）。
 */
