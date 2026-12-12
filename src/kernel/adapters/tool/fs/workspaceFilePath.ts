/**
 * 工作区路径键与差异显示（从 `WorkspaceFileCoordinator` 拆出的**纯函数**工具）。
 *
 * 为什么单独成类：协调器已达到「上帝类」阈值；而路径归一化/排序/哈希是独立的、
 * 可单测的纯逻辑，混在锁与租约里既难读也会把文件推过体量上限。
 */
import { createHash } from 'node:crypto';
import { relative, resolve } from 'node:path';

/** 工作区路径工具。 */
export class WorkspaceFilePath {
  /**
   * 默认大小写不敏感的平台。
   *
   * Windows 文件系统默认不敏感；macOS 的 APFS/HFS+ 默认卷同样不敏感（`README.md` 与
   * `Readme.md` 是同一落盘身份）。只按 win32 折叠会让 macOS 上「同一文件的多个补丁段」
   * 被判成两个目标，后写覆盖前写、静默丢改动。
   */
  private static readonly CASE_INSENSITIVE_PLATFORMS: ReadonlySet<string> = new Set([
    'win32',
    'darwin',
  ]);

  /**
   * 规范化路径键：大小写不敏感文件系统上同一文件可能有两种写法。
   * @param path 绝对或相对路径。
   * @returns 归一化绝对键（不敏感平台转小写）。
   */
  public static keyOf(path: string): string {
    return WorkspaceFilePath.foldCase(resolve(path));
  }

  /**
   * 按平台折叠大小写（不解析路径）。
   *
   * 供「键不是路径」的场景复用同一口径（如内容账本对命令文本做大小写归一），
   * 避免各处再写一份 `process.platform === 'win32'`。
   * @param text 待折叠文本。
   * @returns 不敏感平台上的小写文本；其它平台原样。
   */
  public static foldCase(text: string): string {
    // 平台分支：单平台覆盖率只能覆盖一侧，按平台口径忽略。
    /* v8 ignore next 1 */
    return WorkspaceFilePath.CASE_INSENSITIVE_PLATFORMS.has(process.platform)
      ? text.toLowerCase()
      : text;
  }

  /**
   * 去重并按锁键排序（固定顺序 = 不会形成等待环）。
   * @param paths 绝对路径列表。
   * @returns 排序后的唯一路径。
   */
  public static uniqueSorted(paths: readonly string[]): string[] {
    const byKey = new Map<string, string>();
    for (const path of paths) {
      const absolute = resolve(path);
      byKey.set(WorkspaceFilePath.keyOf(absolute), absolute);
    }
    return [...byKey.entries()]
      // byKey 已按 key 去重，比较的两键必不相等，故只需区分大小。
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([, path]) => path);
  }

  /**
   * 锁目录哈希（同一路径在所有进程中得到同一锁名）。
   * @param key 归一化路径。
   * @returns sha256 十六进制串。
   */
  public static hashOf(key: string): string {
    return createHash('sha256').update(key, 'utf8').digest('hex');
  }

  /**
   * 生成面向用户的相对路径。
   * @param root 工作区根。
   * @param absolutePath 绝对路径。
   * @returns 相对工作区路径；跨根时退回绝对路径。
   */
  public static displayOf(root: string, absolutePath: string): string {
    const rel = relative(root, absolutePath);
    return rel === '' || rel.startsWith('..') ? absolutePath : rel;
  }
}
