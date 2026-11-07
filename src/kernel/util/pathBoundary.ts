import { isAbsolute, relative, resolve } from 'node:path';

/**
 * 路径边界判定（单一实现）。
 *
 * 为什么需要：四个 OS 沙箱后端（landlock / unshare / bwrap / seatbelt）都用裸
 * `target.startsWith(workspace)` 判「是否在工作区内」。前缀比较不是路径包含：
 * 工作区 `/home/u/proj` 会把**兄弟目录** `/home/u/proj-secret` 判成区内，
 * 于是越界写在 `file_write` 决策层被放行（2026-11-07 审计 P1-10）。
 *
 * 本类按 `resolve` + `relative` 判定：目标等于根，或相对路径不是 `..` 且非绝对路径。
 * 大小写敏感性跟随平台文件系统（Windows 上 `path.relative` 已按平台归一，不做额外折叠——
 * 需要大小写不敏感语义的调用方应自行归一后再调用，避免在 Linux 上把两个不同文件混为一谈）。
 */
export class PathBoundary {
  private constructor() {}

  /**
   * 判定目标路径是否落在根目录内（含根本身）。
   *
   * @param root 根目录（工作区）。
   * @param target 待判定路径（可为相对路径，按当前工作目录解析）。
   * @returns 目标在根内时为 true。
   */
  public static contains(root: string, target: string): boolean {
    const normalizedRoot = resolve(root);
    const normalizedTarget = resolve(target);
    const rel = relative(normalizedRoot, normalizedTarget);
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
  }
}
