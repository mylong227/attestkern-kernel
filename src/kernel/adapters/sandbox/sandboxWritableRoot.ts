import { resolve } from 'node:path';
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';
import { PathBoundary } from '../../util/pathBoundary.ts';

/**
 * 沙箱可写根校验（2026-12-12 CR R4/p22-4）：`wrapCommand(command, cwd)` 的 `cwd`
 * 会被后端当成「唯一可写 bind 目标」，故它必须落在构造期 `workspaceRoot` 内。
 *
 * 为什么不信任调用栈参数：`wrapCommand` 是公开端口，第三方嵌入者传任意目录都能把该目录
 * 变成沙箱的可写根；插件 Worker 又把安装目录当 cwd 传进来。可写边界不能由调用方决定。
 * 三个 OS 后端（bwrap / landlock / seatbelt）共用本类，避免各写一份 `startsWith` 判定
 * （第二份手写 = 收敛信号；判定语义必须是 `PathBoundary` 的词法 + realpath 双重遏制）。
 */
export class SandboxWritableRoot {
  // 纯静态类：私有构造器禁止实例化，任何运行路径都不会调用它。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 解析并校验本次命令的可写根。
   *
   * @param workspaceRoot 构造期沙箱根。
   * @param cwd 调用方给出的工作目录（相对路径按进程 cwd 解析；后端调用点传的都是绝对路径）。
   * @returns 已规范化的可写根绝对路径。
   * @throws {AttestError} cwd 越界（词法或 realpath 逃逸）时抛出 `PATH_OUTSIDE_WORKSPACE`。
   */
  public static requireInside(workspaceRoot: string, cwd: string): string {
    const root = resolve(workspaceRoot);
    const target = resolve(cwd);
    if (!PathBoundary.contains(root, target)) {
      throw new AttestError(
        ErrorCode.PATH_OUTSIDE_WORKSPACE,
        `沙箱拒绝 cwd：${String(cwd)} 不在 workspace（${String(root)}）内。` +
          `可写根由构造期工作区决定，不能由调用参数指定（fail-closed）`,
      );
    }
    return target;
  }
}
