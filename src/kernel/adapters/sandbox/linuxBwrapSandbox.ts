import { execFileSync } from 'node:child_process';
import type { SandboxAction } from '../../../contracts/ports/runtime/sandbox/sandboxAction.ts';
import type { SandboxDecision } from '../../../contracts/ports/runtime/sandbox/sandboxDecision.ts';
import type { SandboxPort } from '../../../contracts/ports/runtime/sandbox/sandboxPort.ts';
import { PosixShell } from '../../util/posixShell.ts';
import { PathBoundary } from '../../util/pathBoundary.ts';
import { SandboxWritableRoot } from './sandboxWritableRoot.ts';

/**
 * Linux bubblewrap (bwrap) OS 级沙箱后端（A1）。
 *
 * fail-closed 铁律：若探测不到 `bwrap` 二进制，check() 一律返回
 * `{allowed:false}`，绝不谎称已隔离、绝不静默放行。
 */
export class LinuxBwrapSandbox implements SandboxPort {
  /** 沙箱后端名称（标识此 bwrap 实现）。 */
  public readonly name = 'linux-bwrap';

  /**
   * @param workspace 受限写入的 workspace 根目录（bwrap 可写 bind 的子路径）。
   */
  public constructor(private readonly workspace: string) {}

  /** 探测结果缓存（2026-11-07 审计 P1-28：每次 check 同步 spawn 探测会拖慢每个动作）。 */
  private probe: boolean | undefined;

  /** 探测 bwrap 是否可用（catch 全部异常，缺二进制即视为不可用）。
   * @returns `which bwrap` 成功时为 true。
   */
  private hasBwrap(): boolean {
    if (this.probe !== undefined) {
      return this.probe;
    }
    try {
      execFileSync('which', ['bwrap'], { stdio: 'ignore' });
      this.probe = true;
    } catch {
      this.probe = false;
    }
    return this.probe;
  }

  /** 受限策略：默认拒绝网络；写仅限 workspace；命令执行走 bwrap 隔离。
   * @param action 待裁决的沙箱动作。
   * @returns 决策结果（写越界/未知动作 fail-closed 拒绝并附原因）。
   */
  private restrictedDecision(action: SandboxAction): SandboxDecision {
    switch (action.kind) {
      case 'file_write':
        if (PathBoundary.contains(this.workspace, action.target)) {
          return { allowed: true };
        }
        return {
          allowed: false,
          reason: `bwrap 策略：写操作仅限 workspace (${String(this.workspace)})`,
          category: 'path',
        };
      case 'file_read':
        // 只读全局 ro-bind 可见，放行。
        return { allowed: true };
      case 'command':
        // 命令执行将被 bwrap 隔离（--unshare-net 禁网络）。
        return { allowed: true };
      default:
        return { allowed: false, reason: `bwrap 未知动作`, category: 'other' };
    }
  }

  /** 同步审批端口：返回受限决策（与 check 同策略，但非 Promise）。
   * @param action 待审批的沙箱动作。
   * @returns 沙箱决策（bwrap 不可用时 fail-closed 拒绝）。
   */
  public decide(action: SandboxAction): SandboxDecision {
    if (!this.hasBwrap()) {
      return {
        allowed: false,
        reason: `bwrap 不可用，无法提供 Linux 隔离（fail-closed）`,
        category: 'os',
      };
    }
    return this.restrictedDecision(action);
  }

  /**
   * 异步审批：bwrap 可用时返回受限决策，不可用时 fail-closed 拒绝。
   * @param action 待审批的沙箱动作
   * @returns 沙箱决策（允许/拒绝 + 理由 + 类别）
   */
  public async check(action: SandboxAction): Promise<SandboxDecision> {
    if (!this.hasBwrap()) {
      return {
        allowed: false,
        reason: `bwrap 不可用，无法提供 Linux 隔离（fail-closed）`,
        category: 'os',
      };
    }
    return this.restrictedDecision(action);
  }

  /**
   * 返回将要执行的完整 bwrap 命令行（供测试断言隔离意图）。
   * 策略：根只读 bind，workspace 可写，禁网络，随父进程退出。
   *
   * @param command 将要在沙箱内执行的命令。
   * @param args 命令参数。
   * @param workspace 工作区根目录（可写 bind 目标）。
   * @returns bwrap 完整命令行参数数组。
   */
  public dryRun(command: string, args: readonly string[], workspace: string): string[] {
    return [
      'bwrap',
      '--ro-bind',
      '/',
      '/',
      '--bind',
      workspace,
      workspace,
      '--unshare-net',
      '--die-with-parent',
      command,
      ...args,
    ];
  }

  /**
   * 把 shell 命令包进 bwrap：`bwrap ... -- /bin/sh -c '<command>'`。
   * 只做 argv → 命令文本的还原；策略/审批仍在外层按原命令执行。
   *
   * `cwd` 是 bwrap 的**可写 bind 目标**，必须落在构造期 workspace 内（2026-12-12 CR R4/p22-4）；
   * 子代理/隔离工作流要按自己的根执行时先 `rescope(子根)`，不能把任意目录当可写根传进来。
   * @param command 原始 shell 命令
   * @param cwd 工作目录（须在沙箱根内；作为可写 bind 目标）
   * @returns 包装后的命令文本
   * @throws cwd 越界时 fail-closed 抛出
   */
  public wrapCommand(command: string, cwd: string): string {
    const writable = SandboxWritableRoot.requireInside(this.workspace, cwd);
    return PosixShell.command(this.dryRun('/bin/sh', ['-c', command], writable));
  }
}
