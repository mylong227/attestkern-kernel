import { closeSync, openSync, readSync, statSync } from 'node:fs';
import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import { WorkspaceGuard } from './workspaceGuard.ts';
import { PathTraversalError } from './pathTraversalError.ts';
import { FileErrorCode } from '../../foundation/fileErrorCode.ts';

import type { WorkspaceSafeFsErrorCode } from './workspaceSafeFs/workspaceSafeFsErrorCode.ts';
import type { WorkspaceSafeFsOptions } from './workspaceSafeFs/workspaceSafeFsOptions.ts';
import type { WorkspaceSafeReadResult } from './workspaceSafeFs/workspaceSafeReadResult.ts';
import type { WorkspaceSafeStatResult } from './workspaceSafeFs/workspaceSafeStatResult.ts';

export type { WorkspaceSafeFsErrorCode } from './workspaceSafeFs/workspaceSafeFsErrorCode.ts';
export type { WorkspaceSafeFsOptions } from './workspaceSafeFs/workspaceSafeFsOptions.ts';
export type { WorkspaceSafeReadResult } from './workspaceSafeFs/workspaceSafeReadResult.ts';
export type { WorkspaceSafeStatResult } from './workspaceSafeFs/workspaceSafeStatResult.ts';

/**
 * 工作区安全文件读取器（只读）。
 *
 * 职责边界：
 * - **路径**：一律经 `WorkspaceGuard.resolveSafe`（词法 + realpath），越界/符号链接逃逸
 *   返回 `outside_workspace`，绝不抛到调用方；
 * - **IO**：先 `stat` 判普通文件与大小，再 `open/read`；短读循环到上限或 EOF，
 *   不用 `readFileSync` 整读（大文件不会撑爆内存）；
 * - **错误**：机器码结果而不是异常（调用方按产品文案映射）。
 *
 * 这是应用层 `SafeFs` 的通用内核版本：HTTP 文件下载、预览源、UI 代码视图共用同一实现，
 * Windows junction / UNC / 大小写语义只在 `WorkspaceGuard` 里维护一份。
 */
export class WorkspaceSafeFs {
  /** 默认单次读取硬上限：64 MiB（与应用既有口径一致）。 */
  public static readonly DEFAULT_HARD_READ_CAP = 64 * 1024 * 1024;

  /** 生效的读取上限。 */
  private readonly hardReadCap: number;

  /**
   * @param guard 已构造的工作区守卫（同一根可复用）
   * @param options 读取上限
   */
  private constructor(
    private readonly guard: WorkspaceGuard,
    options: WorkspaceSafeFsOptions,
  ) {
    this.hardReadCap = Math.max(
      1,
      Math.floor(options.hardReadCap ?? WorkspaceSafeFs.DEFAULT_HARD_READ_CAP),
    );
  }

  /**
   * 为工作区根构造读取器。
   * @param root 工作区根（空串拒绝）
   * @param options 读取上限
   * @returns 读取器
   * @throws AttestError 根为空时（INVALID_ARGUMENT）
   */
  public static of(root: string, options: WorkspaceSafeFsOptions = {}): WorkspaceSafeFs {
    if (root.trim() === '') {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, 'workspace root must not be empty');
    }
    return new WorkspaceSafeFs(new WorkspaceGuard(root), options);
  }

  /**
   * 解析工作区相对路径为安全绝对路径。
   * @param relativePath 相对路径
   * @returns 绝对路径
   * @throws PathTraversalError 越界 / 符号链接逃逸
   */
  public resolve(relativePath: string): string {
    return this.guard.resolveSafe(relativePath);
  }

  /**
   * 探测工作区内路径（不读内容）。
   * @param relativePath 相对路径
   * @returns 大小/是否普通文件/修改时间，或机读错误
   */
  public stat(relativePath: string): WorkspaceSafeStatResult {
    if (relativePath === '') {
      return { ok: false, code: 'missing', message: 'path is empty' };
    }
    let target: string;
    try {
      target = this.guard.resolveSafe(relativePath);
    } catch (error) {
      return WorkspaceSafeFs.pathFailure(error, relativePath);
    }
    try {
      const info = statSync(target);
      return {
        ok: true,
        size: info.size,
        isFile: info.isFile(),
        mtimeMs: info.mtimeMs,
      };
    } catch (error) {
      return WorkspaceSafeFs.ioFailure(error, relativePath);
    }
  }

  /**
   * 读取工作区内普通文件（有界；短读循环到上限或 EOF）。
   * @param relativePath 相对路径
   * @param maxBytes 本次读取上限（缺省 hardReadCap；仍受 hardReadCap 约束）
   * @returns 读取结果；越界/缺失/目录/超限均返回机读错误
   */
  public read(relativePath: string, maxBytes?: number): WorkspaceSafeReadResult {
    let target: string;
    try {
      target = this.guard.resolveSafe(relativePath);
    } catch (error) {
      return WorkspaceSafeFs.pathFailure(error, relativePath);
    }
    let info: ReturnType<typeof statSync>;
    try {
      info = statSync(target);
    } catch (error) {
      return WorkspaceSafeFs.ioFailure(error, relativePath);
    }
    if (!info.isFile()) {
      return { ok: false, code: 'not_file', message: `not a regular file: ${relativePath}` };
    }
    if (info.size > this.hardReadCap) {
      return {
        ok: false,
        code: 'too_large',
        message: `file exceeds ${String(this.hardReadCap)} bytes`,
      };
    }
    const requested =
      maxBytes === undefined || !Number.isFinite(maxBytes) || maxBytes <= 0
        ? this.hardReadCap
        : Math.floor(maxBytes);
    const limit = Math.max(0, Math.min(info.size, requested, this.hardReadCap));
    try {
      const fd = openSync(target, 'r');
      try {
        const buffer = Buffer.alloc(limit);
        let read = 0;
        // `readSync` 允许短读（接近 EOF / 网络盘）：必须循环，否则 Buffer 尾部是 0 填充。
        while (read < limit) {
          const count = readSync(fd, buffer, read, limit - read, read);
          /* v8 ignore next 1 */
          if (count <= 0) break;
          read += count;
        }
        return {
          ok: true,
          target,
          /* v8 ignore next 1 */
          buffer: read === limit ? buffer : buffer.subarray(0, read),
          size: info.size,
        };
      } finally {
        closeSync(fd);
      }
    /* v8 ignore next 4 */
    } catch (error) {
      // 打开/读取阶段的 IO 失败无法在同步路径上稳定注入（stat 的 IO 分类已由判据覆盖）。
      return WorkspaceSafeFs.ioFailure(error, relativePath);
    }
  }
  /**
   * 读取工作区内文本（UTF-8）。
   * @param relativePath 相对路径
   * @param maxBytes 本次读取上限
   * @returns 文本与是否截断；失败返回机读错误
   */
  public readText(
    relativePath: string,
    maxBytes?: number,
  ): { readonly ok: true; readonly text: string; readonly truncated: boolean; readonly size: number } | {
    readonly ok: false;
    readonly code: WorkspaceSafeFsErrorCode;
    readonly message: string;
  } {
    const result = this.read(relativePath, maxBytes);
    if (!result.ok) return result;
    const limit =
      maxBytes === undefined || !Number.isFinite(maxBytes) || maxBytes <= 0
        ? this.hardReadCap
        : Math.floor(maxBytes);
    return {
      ok: true,
      text: result.buffer.toString('utf8'),
      truncated: result.size > Math.min(limit, this.hardReadCap),
      size: result.size,
    };
  }

  /**
   * 把路径守卫异常收敛为机读结果。
   * @param error 捕获值
   * @param relativePath 原相对路径
   * @returns 失败结果
   */
  public static pathFailure(
    error: unknown,
    relativePath: string,
  ): { readonly ok: false; readonly code: WorkspaceSafeFsErrorCode; readonly message: string } {
    if (error instanceof PathTraversalError) {
      return { ok: false, code: 'outside_workspace', message: error.message };
    }
    return {
      ok: false,
      code: 'io_error',
      message: `cannot resolve ${relativePath}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  /**
   * 把 Node IO 错误收敛为机读结果（ENOENT ⇒ missing，其余 ⇒ io_error）。
   * @param error 捕获值
   * @param relativePath 原相对路径
   * @returns 失败结果
   */
  public static ioFailure(
    error: unknown,
    relativePath: string,
  ): { readonly ok: false; readonly code: WorkspaceSafeFsErrorCode; readonly message: string } {
    const code = FileErrorCode.of(error);
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return { ok: false, code: 'missing', message: `not found: ${relativePath}` };
    }
    return {
      ok: false,
      code: 'io_error',
      message: `cannot access ${relativePath}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}