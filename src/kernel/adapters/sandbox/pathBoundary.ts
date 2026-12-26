import { resolve } from 'node:path';
import { WorkspaceGuard } from '../../util/api/workspace.ts';

/**
 * 路径边界判定（唯一实现：委托 {@link WorkspaceGuard}）。
 *
 * 为什么需要：四个 OS 沙箱后端（landlock / unshare / bwrap / seatbelt）都用裸
 * `target.startsWith(workspace)` 判「是否在工作区内」。前缀比较不是路径包含：
 * 工作区 `/home/u/proj` 会把**兄弟目录** `/home/u/proj-secret` 判成区内，
 * 于是越界写在 `file_write` 决策层被放行（2026-11-07 审计 P1-10）。
 *
 * 2026-11-08 审计 P1（三份路径包含实现收敛）：本类此前是**第二份手写实现**——只用
 * `resolve` + `relative` 做词法判定；第三份在 `ContainerSandbox.isInsideWorkspace`
 * （词法 + 小写前缀）。三者语义不一致：工作区内的软链 / junction 指向工作区外时，词法层判
 * 「在区内」，OS 沙箱后端就在 `file_write` 决策层放行，只剩文件工具自己的 `WorkspaceGuard`
 * 兜底。现在本类委托 `WorkspaceGuard.isInside`（词法越界 + realpath 逃逸 + Windows 大小写
 * 折叠），三件事只有一份实现，每个沙箱后端自动获得真实语义。
 *
 * 附带修正：旧判定用 `rel.startsWith('..')`，会把字面名为 `..foo` 的合法子项误拒；
 * `WorkspaceGuard` 用 `base + sep` 前缀比较，`..foo` 正确判为区内，且包含性不削弱
 * （`/w/proj-evil` 仍判区外）。
 */
export class PathBoundary {
  // 私有构造器：纯静态类禁止实例化——没有任何实例构造路径，v8 函数计数恒为未执行。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 判定目标路径是否落在根目录内（含根本身）。
   *
   * 相对路径按**当前工作目录**解析（保持旧签名语义；各沙箱后端传入的都是绝对路径）。
   * 根不存在（测试夹具 / 工作区尚未初始化）时无真实逃逸面可解析，退回词法判定。
   *
   * @param root 根目录（工作区）。
   * @param target 待判定路径（绝对路径，或按进程 cwd 解析的相对路径）。
   * @returns 目标在根内（含等于根）时为 true。
   */
  public static contains(root: string, target: string): boolean {
    return new WorkspaceGuard(root).isInside(resolve(target));
  }
}
