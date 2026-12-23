import { PathTraversalError } from './pathTraversalError.ts';
import { realpathSync, existsSync } from 'node:fs';
import { resolve, sep, dirname } from 'node:path';
import { FileErrorCode } from '../../foundation/fileErrorCode.ts';

/** 路径越界 / 符号链接逃逸错误。 */

/**
 * 工作区路径守卫：阻止路径越界访问工作区之外。
 * 判定分两层：
 *  1. 词法越界（最快、零 IO、不依赖真实文件系统）；
 *  2. 真实路径越界——当工作区根真实存在时，经 realpath 展开符号链接 / junction，
 *     拦截「词法在内、真实指向在外」的逃逸（如工作区内软链指向 /etc）。
 */
export class WorkspaceGuard {
  private readonly base: string;
  /** Windows 文件系统大小写不敏感：前缀比较须大小写归一（2026-10-03 修，审计 T4）。 */
  private readonly caseInsensitive: boolean;
  /** 真实路径解析器（构造注入；缺省 `realpathSync`，测试可注入失败/受控实现）。 */
  private readonly realpath: (path: string) => string;

  /**
   * @param workspaceRoot 工作区根。
   * @param realpath 真实路径解析器（缺省 `node:fs.realpathSync`）。
   */
  public constructor(
    workspaceRoot: string,
    realpath: (path: string) => string = realpathSync,
  ) {
    this.base = resolve(workspaceRoot);
    this.caseInsensitive = process.platform === 'win32';
    this.realpath = realpath;
  }

  /** 相对路径是否落在工作区内（词法 + 真实路径双重判定，拦截 symlink 逃逸）。 */
  public isInside(relativePath: string): boolean {
    try {
      this.resolveSafe(relativePath);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 解析相对路径为安全绝对路径；一旦越界或经符号链接逃逸出工作区即抛错。
   * 调用方可直接拿返回值做实际 IO，复用同一道校验。
   */
  public resolveSafe(relativePath: string): string {
    const lexical = resolve(this.base, relativePath);
    // 1) 词法越界直接拒（最快、零 IO）。前缀比较大小写归一：Windows 文件系统本身大小写
    //    不敏感，模型从 shell 输出/报错里拿到的大小写变体（`D:/DeepSeek/...`）是**同一文件**，
    //    词法层误拒会让模型在「路径越界」的错误提示下反复试错（fail-closed 方向不变，只是
    //    消除假阳性拒绝）。
    if (
      lexical !== this.base &&
      !WorkspaceGuard.hasPrefix(lexical, this.base, this.caseInsensitive)
    ) {
      throw new PathTraversalError(`路径词法越界: ${String(relativePath)}`);
    }
    // 2) 真实路径校验：仅当工作区根真实存在时才做——symlink 逃逸需要真实 fs 才能解析。
    //    根不存在（测试夹具 / 尚未初始化）时无真实逃逸面，退回词法判定已足够。
    //    注意：不能用 `realBase === this.base` 判断是否跳过——根本身就是规范化真实路径时，
    //    realpath 会返回与之相等的字符串，必须改用 existsSync 区分「根不存在」。
    const realBase = this.rp(this.base);
    if (realBase === undefined) {
      if (!existsSync(this.base)) {
        // 根不存在（测试夹具 / 尚未初始化）：无真实逃逸面，词法判定已足够。
        return lexical;
      }
      // 根存在却解析不出真实路径（EPERM/EBUSY/EACCES/超长路径）：不能退回纯词法，
      // 否则 symlink/junction 遏制这一层会**静默消失**（fail-open）。
      throw new PathTraversalError(
        `无法解析工作区根的真实路径（fail-closed）：${this.base}`,
      );
    }
    const realChild = this.realpathExisting(lexical);
    if (realChild === undefined) {
      throw new PathTraversalError(
        `无法确认路径的真实落点（fail-closed）：${String(relativePath)}`,
      );
    }
    if (
      realChild !== realBase &&
      !WorkspaceGuard.hasPrefix(realChild, realBase, this.caseInsensitive)
    ) {
      throw new PathTraversalError(`路径经符号链接逃逸出工作区: ${String(relativePath)}`);
    }
    return lexical;
  }

  /**
   * 前缀包含判定（`child === base` 或 `child` 以 `base + sep` 开头）。
   *
   * 2026-12-12 CR4：基准目录**本身就是根**（`/`、`C:\`、`\\server\share\`）时已以分隔符结尾，
   * 再拼一个 `sep` 会得到 `//` / `C:\\` ⇒ 任何子路径都不满足前缀，整个工作区不可用。
   * 故基准已带尾分隔符时直接用它做前缀。
   * @param child 子路径（已 resolve）。
   * @param base 基准目录（已 resolve）。
   * @param caseInsensitive true 时两侧统一小写后再比（Windows）。
   * @returns child 位于 base 内（含等于 base）时 true。
   */
  private static hasPrefix(child: string, base: string, caseInsensitive: boolean): boolean {
    if (caseInsensitive) {
      child = child.toLowerCase();
      base = base.toLowerCase();
    }
    if (child === base) {
      return true;
    }
    const prefix = base.endsWith(sep) ? base : base + sep;
    return child.startsWith(prefix);
  }

  /** realpath；失败（路径不存在 / 无权限）返回 undefined（由调用方按 fail-closed 决定）。 */
  private rp(p: string): string | undefined {
    try {
      return this.realpath(p);
    } catch {
      return undefined;
    }
  }

  /**
   * 解析已存在路径的 realpath；路径不存在则沿父目录上溯至首个真实存在的祖先。
   *
   * 只有「可证明不存在」（ENOENT/ENOTDIR）才允许上溯；权限/占用等不可判定错误返回
   * undefined，让调用方 fail-closed——旧实现在这类错误上静默返回词法路径，等于关掉遏制。
   */
  private realpathExisting(p: string): string | undefined {
    try {
      return this.realpath(p);
    } catch (error) {
      const code = FileErrorCode.of(error);
      if (code !== 'ENOENT' && code !== 'ENOTDIR') return undefined;
      const parent = dirname(p);
      if (parent === p) return undefined;
      return this.realpathExisting(parent);
    }
  }
}
export { PathTraversalError };
