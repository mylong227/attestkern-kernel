import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import type { SandboxAction, SandboxDecision, SandboxPort } from '../../../contracts/ports/runtime/sandbox.ts';
import { PosixShell } from '../../util/posixShell.ts';
import { PathBoundary } from '../../util/pathBoundary.ts';

/**
 * macOS seatbelt (sandbox-exec) OS 级沙箱后端（A2）。
 *
 * fail-closed 铁律：非 macOS 平台或探测不到 `sandbox-exec`，
 * check() 一律返回 `{allowed:false}`，绝不谎称已隔离。
 *
 * 2026-11-08 审计 P2（profile 注入 + 可写 profile 位置）：
 *  - 旧实现把 workspace 原样插进 SBPL `(subpath "${workspace}")`：workspace 路径里出现 `"`
 *    或 `)` 即可闭合字符串/表达式，注入任意 SBPL 规则（例如 `(allow network-outbound)`）；
 *    现在对 `\` 与 `"` 做 SBPL 转义；
 *  - 旧实现把 `.seatbelt.sb` 写进**工作区**（工作区对被沙箱进程可写）⇒ 沙箱内进程可改写
 *    并发 spawn 正在使用的策略文件；现在写到 OS 临时目录（mkdtemp + 0600），并在进程退出
 *    （或显式 {@link MacOsSeatbeltSandbox.cleanup}）时删除。
 */
export class MacOsSeatbeltSandbox implements SandboxPort {
  /** 沙箱后端标识名（SandboxPort 注册键，用于诊断）。 */
  public readonly name = 'macos-seatbelt';

  /**
   * @param workspace 受限写入的 workspace 根目录（profile 中唯一可写子路径）。
   */
  public constructor(private readonly workspace: string) {}

  /** 探测结果缓存（2026-11-07 审计 P1-28：每次 check 同步 spawn 探测会拖慢每个动作）。 */
  private probe: boolean | undefined;

  /** 本实例创建过的临时 profile 路径集合（退出/清理时删除）。 */
  private readonly temporaryProfiles = new Set<string>();

  /** 是否已挂上进程退出清理钩子（只挂一次）。 */
  private exitHookArmed = false;

  /** 仅 macOS 平台且 sandbox-exec 可用才算可用。
   * @returns 平台为 darwin 且 `which sandbox-exec` 成功时为 true。
   */
  private hasSandboxExec(): boolean {
    if (this.probe !== undefined) {
      return this.probe;
    }
    if (process.platform !== 'darwin') {
      this.probe = false;
      return false;
    }
    try {
      execFileSync('which', ['sandbox-exec'], { stdio: 'ignore' });
      this.probe = true;
    } catch {
      this.probe = false;
    }
    return this.probe;
  }

  /**
   * 本后端在当前机器上是否可用（组合根的缺省沙箱探测用；2026-11-07 审计 P1-44）。
   * @returns darwin 且 sandbox-exec 在位时为 true。
   */
  public isAvailable(): boolean {
    return this.hasSandboxExec();
  }

  /**
   * SBPL 字符串转义：只转义 `\` 与 `"`（SBPL 字符串里这两个字符会改变语义）。
   *
   * 不转义会怎样：workspace 为 `/x/ev") (allow network-outbound)` 时，旧实现生成
   * `(subpath "/x/ev") (allow network-outbound)")` —— 注入的规则直接生效。
   *
   * @param value 原始文本（workspace 路径等）。
   * @returns 可安全放进 SBPL 双引号字符串的文本。
   */
  public escapeSbplString(value: string): string {
    return value.replace(/\\/gu, '\\\\').replace(/"/gu, '\\"');
  }

  /** 生成 seatbelt profile 文本：禁网络出站，读写限 workspace。
   * @param workspace profile 中唯一可写的子路径（会被 SBPL 转义）。
   * @returns .sb profile 文本（deny default 基线 + 最小放行）。
   */
  private buildProfile(workspace: string): string {
    return [
      '(version 1)',
      '(deny default)',
      '(allow process*)',
      '(allow file-read* (subpath "/"))',
      `(allow file-read* file-write* (subpath "${this.escapeSbplString(workspace)}"))`,
      '(deny network-outbound)',
      '(allow network-outbound (local ip))',
    ].join('\n');
  }

  /** 受限策略：写仅限 workspace；禁网络出站；命令执行走 sandbox-exec。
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
          reason: `seatbelt 策略：写操作仅限 workspace (${this.workspace})`,
          category: 'path',
        };
      case 'file_read':
        return { allowed: true };
      case 'command':
        return { allowed: true };
      default:
        return { allowed: false, reason: 'seatbelt 未知动作', category: 'other' };
    }
  }

  /**
   * 同步决策单条动作的允许性：sandbox-exec 不可用则 fail-closed 拒绝；否则按受限策略裁定
   * （写仅限 workspace、读/命令放行、未知动作拒绝）。
   *
   * @param action 待裁决的沙箱动作
   * @returns 决策结果（allowed 及可选的 reason/category）
   */
  public decide(action: SandboxAction): SandboxDecision {
    if (!this.hasSandboxExec()) {
      return {
        allowed: false,
        reason: 'sandbox-exec 不可用（非 macOS 或缺失）',
        category: 'os',
      };
    }
    return this.restrictedDecision(action);
  }

  /**
   * 异步校验单条动作的允许性：语义与 {@link decide} 一致，sandbox-exec 不可用即 fail-closed 拒绝。
   *
   * @param action 待校验的沙箱动作
   * @returns 决策结果（allowed 及可选的 reason/category）
   */
  public async check(action: SandboxAction): Promise<SandboxDecision> {
    if (!this.hasSandboxExec()) {
      return {
        allowed: false,
        reason: 'sandbox-exec 不可用（非 macOS 或缺失）',
        category: 'os',
      };
    }
    return this.restrictedDecision(action);
  }

  /**
   * 返回将要执行的 sandbox-exec 命令行（含 .sb profile 路径，供测试断言）。
   * profilePath 为将要写入的 .sb 路径（dryRun 不实际写文件/执行）。
   *
   * 2026-11-08 审计 P2：缺省路径改为 **OS 临时目录**（不再落在工作区内）；
   * 真正落盘由 {@link wrapCommand} 用 `mkdtemp` 生成唯一路径后显式传入。
   *
   * @param command 将要在沙箱内执行的命令。
   * @param args 命令参数。
   * @param _workspace 工作区根目录（保留在签名中：profile 的写入位置已与工作区解耦）。
   * @param profilePath .sb profile 写入路径（默认 `<tmpdir>/omniharness-seatbelt/policy.sb`，工作区外）。
   * @returns sandbox-exec 完整命令行参数数组。
   */
  public dryRun(
    command: string,
    args: readonly string[],
    _workspace: string,
    profilePath = join(tmpdir(), 'omniharness-seatbelt', 'policy.sb'),
  ): string[] {
    return ['sandbox-exec', '-f', profilePath, command, ...args];
  }

  /**
   * 把 shell 命令包进 seatbelt：先把 profile 写到**工作区外**的临时目录（0600），
   * 再 `sandbox-exec -f ... /bin/sh -c '<cmd>'`。
   *
   * 为什么不能放工作区：工作区对被沙箱进程可写 ⇒ 沙箱内进程可改写并发 spawn 正在使用的
   * 策略文件（2026-11-08 审计 P2）。临时文件在进程退出或 {@link cleanup} 时删除。
   *
   * @param command 原始 shell 命令
   * @param cwd 工作区根（同时作为 profile 中唯一可写子路径）
   * @returns 包装后的命令文本
   */
  public wrapCommand(command: string, cwd: string): string {
    const directory = mkdtempSync(join(tmpdir(), 'omniharness-seatbelt-'));
    const profilePath = join(directory, 'policy.sb');
    writeFileSync(profilePath, this.profileText(cwd), { encoding: 'utf8', mode: 0o600 });
    this.temporaryProfiles.add(profilePath);
    this.armExitCleanup();
    return PosixShell.command(this.dryRun('/bin/sh', ['-c', command], cwd, profilePath));
  }

  /**
   * 删除本实例创建的全部临时 profile（幂等；进程退出时也会自动调用）。
   * @returns 无返回值。
   */
  public cleanup(): void {
    for (const profilePath of this.temporaryProfiles) {
      try {
        rmSync(dirname(profilePath), { recursive: true, force: true });
      } catch {
        // 清理失败不改变裁决语义：profile 在 OS 临时目录且 0600，不构成策略注入面。
      }
    }
    this.temporaryProfiles.clear();
  }

  /** 挂进程退出清理钩子（每个实例只挂一次）。 */
  private armExitCleanup(): void {
    if (this.exitHookArmed) {
      return;
    }
    this.exitHookArmed = true;
    process.once('exit', () => this.cleanup());
  }

  /** 暴露生成的 .sb profile 文本，便于测试断言隔离意图。
   * @param workspace profile 中唯一可写的子路径。
   * @returns seatbelt profile 文本。
   */
  public profileText(workspace: string): string {
    return this.buildProfile(workspace);
  }
}
