import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import type { SandboxAction } from '../../../contracts/ports/runtime/sandbox/sandboxAction.ts';
import type { SandboxDecision } from '../../../contracts/ports/runtime/sandbox/sandboxDecision.ts';
import type { SandboxPort } from '../../../contracts/ports/runtime/sandbox/sandboxPort.ts';
import { PosixShell } from '../../util/posixShell.ts';
import { PathBoundary } from '../../util/pathBoundary.ts';
import { SandboxWritableRoot } from './sandboxWritableRoot.ts';
import { StaleTempSweep } from './staleTempSweep.ts';

/** 每条命令的临时 profile 目录前缀（目录唯一 ⇒ profile 路径唯一）。 */
const PROFILE_DIR_PREFIX = 'attestkern-seatbelt-';

/** 临时 profile 文件名（目录已唯一，文件名固定便于诊断）。 */
const PROFILE_FILE_NAME = 'profile.sb';

/** 构造期清扫的陈旧阈值：超过 1 小时的临时 profile 目录视为残留。 */
const STALE_PROFILE_AGE_MS = 60 * 60 * 1000;

/** 构造期最多检查的候选目录数（bounded：异常巨大的 tmpdir 不拖慢构造）。 */
const STALE_SWEEP_LIMIT = 256;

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
 *    并发 spawn 正在使用的策略文件；现在写到 OS 临时目录（mkdtemp + 0600）。
 *
 * 2026-11-08 审计 §5.5（per-command 隔离）：
 *  - 旧实现每个**实例**只有一个 profile 文件，并发 `wrapCommand` 调用共享同一路径，
 *    存在「后写覆盖 → 先 spawn 读到新策略」的跨命令改写窗口；现改为**每条命令**一个
 *    `mkdtempSync` 唯一目录 + `profile.sb`（0600），跨命令不再共享可写文件；
 *  - 诚实边界：本层**无法在 spawn 后立即删除** profile——`wrapCommand` 只返回命令文本，
 *    没有 spawn/close 钩子，删除必须等显式 {@link MacOsSeatbeltSandbox.cleanup} 或进程退出。
 *    唯一文件消除了跨命令改写窗口；残留目录由构造期 best-effort 清扫（> 1 小时）兜底。
 */
export class MacOsSeatbeltSandbox implements SandboxPort {
  /** 全部仍有临时 profile 的实例（静态单例 exit 钩子统一清理，2026-12-12 CR R4/p22-5）。 */
  private static readonly live = new Set<MacOsSeatbeltSandbox>();
  /** 是否已注册全局退出清理（**只注册一次**；早先的实现每个实例各挂一个监听）。 */
  private static exitHookArmed = false;

  /** 沙箱后端标识名（SandboxPort 注册键，用于诊断）。 */
  public readonly name = 'macos-seatbelt';

  /**
   * @param workspace 受限写入的 workspace 根目录（profile 中唯一可写子路径）。
   */
  public constructor(private readonly workspace: string) {
    MacOsSeatbeltSandbox.sweepStaleProfiles();
  }

  /** 探测结果缓存（2026-11-07 审计 P1-28：每次 check 同步 spawn 探测会拖慢每个动作）。 */
  private probe: boolean | undefined;

  /** 本实例创建过的临时 profile 路径集合（退出/清理时删除）。 */
  private readonly temporaryProfiles = new Set<string>();

  /** 每次 `wrapCommand` 的临时 profile 归属（键 = cwd + 命令原文，供命令结束释放）。 */
  private readonly artifacts = new Map<string, Set<string>>();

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

  /** 生成 seatbelt profile 文本：禁网络出站；**全盘可读**，写仅限 workspace。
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
          reason: `seatbelt 策略：写操作仅限 workspace (${String(this.workspace)})`,
          category: 'path',
        };
      case 'file_read':
        return { allowed: true };
      case 'command':
        return { allowed: true };
      default:
        return { allowed: false, reason: `seatbelt 未知动作`, category: 'other' };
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
        reason: `sandbox-exec 不可用（非 macOS 或缺失）`,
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
  /**
   * 以新的工作区根重建同一策略（子代理/隔离工作流）。
   * @param workspaceRoot 新根。
   * @returns 绑定新根的 sandbox。
   */
  public rescope(workspaceRoot: string): SandboxPort {
    return new MacOsSeatbeltSandbox(workspaceRoot);
  }

  public async check(action: SandboxAction): Promise<SandboxDecision> {
    if (!this.hasSandboxExec()) {
      return {
        allowed: false,
        reason: `sandbox-exec 不可用（非 macOS 或缺失）`,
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
   * @param profilePath .sb profile 写入路径（默认 `<tmpdir>/attestkern-seatbelt-/profile.sb`，工作区外）。
   * @returns sandbox-exec 完整命令行参数数组。
   */
  public dryRun(
    command: string,
    args: readonly string[],
    _workspace: string,
    profilePath = join(tmpdir(), PROFILE_DIR_PREFIX, PROFILE_FILE_NAME),
  ): string[] {
    return ['sandbox-exec', '-f', profilePath, command, ...args];
  }

  /**
   * 把 shell 命令包进 seatbelt：先为**本次调用**创建一个唯一临时目录（0600 的 profile），
   * 再 `sandbox-exec -f ... /bin/sh -c '<cmd>'`。
   *
   * 为什么不能放工作区：工作区对被沙箱进程可写 ⇒ 沙箱内进程可改写并发 spawn 正在使用的
   * 策略文件（2026-11-08 审计 P2）。为什么每个**调用**一个目录：并发命令若共享同一个
   * profile 路径，后一次写入会改变先一次已 spawn 进程读到的策略（2026-11-08 审计 §5.5）。
   *
   * 2026-12-12 CR R4/p22-4：`cwd` 会写进「唯一可写子路径」，故先校验它落在构造期
   * `workspace` 内（词法 + realpath）；子代理要按自己的根执行时必须先 `rescope(子根)`。
   * 2026-12-12 CR R4/p22-5：临时 profile 由 `releaseWrappedCommand`（命令结束后）或
   * `cleanup()`（实例/进程收尾）删除；退出钩子收敛为静态单例，实例可被回收。
   *
   * @param command 原始 shell 命令
   * @param cwd 命令工作目录（须在沙箱根内；同时作为 profile 中唯一可写子路径）
   * @returns 包装后的命令文本
   */
  public wrapCommand(command: string, cwd: string): string {
    const writable = SandboxWritableRoot.requireInside(this.workspace, cwd);
    const directory = mkdtempSync(join(tmpdir(), PROFILE_DIR_PREFIX));
    const profilePath = join(directory, PROFILE_FILE_NAME);
    writeFileSync(profilePath, this.profileText(writable), { encoding: 'utf8', mode: 0o600 });
    this.temporaryProfiles.add(profilePath);
    MacOsSeatbeltSandbox.trackArtifact(this.artifacts, command, cwd, profilePath);
    MacOsSeatbeltSandbox.live.add(this);
    MacOsSeatbeltSandbox.armExitCleanup();
    return PosixShell.command(this.dryRun('/bin/sh', ['-c', command], writable, profilePath));
  }

  /**
   * 命令结束即释放本次调用的临时 profile（幂等；2026-12-12 CR R4/p22-5）。
   * @param command 传给 `wrapCommand` 的原始命令文本。
   * @param cwd 传给 `wrapCommand` 的工作目录。
   * @returns 无返回值。
   */
  public releaseWrappedCommand(command: string, cwd: string): void {
    const key = MacOsSeatbeltSandbox.artifactKey(command, cwd);
    const profiles = this.artifacts.get(key);
    this.artifacts.delete(key);
    if (profiles === undefined) {
      return;
    }
    for (const profilePath of profiles) {
      this.temporaryProfiles.delete(profilePath);
      MacOsSeatbeltSandbox.removeDirectoryOf(profilePath);
    }
  }

  /**
   * 删除本实例创建的全部临时 profile（幂等；进程退出时也会自动调用）。
   * @returns 无返回值。
   */
  public cleanup(): void {
    for (const profilePath of this.temporaryProfiles) {
      MacOsSeatbeltSandbox.removeDirectoryOf(profilePath);
    }
    this.temporaryProfiles.clear();
    this.artifacts.clear();
    MacOsSeatbeltSandbox.live.delete(this);
  }

  /**
   * 释放实例持有的临时工件与退出钩子登记（与 {@link cleanup} 同义，供运行时收尾链调用）。
   * @returns 无返回值。
   */
  public dispose(): void {
    this.cleanup();
  }

  /** 删除 profile 所在临时目录（失败静默：0600 临时目录不是策略注入面）。 */
  private static removeDirectoryOf(profilePath: string): void {
    try {
      rmSync(dirname(profilePath), { recursive: true, force: true });
    } catch {
      // 清理失败不改变裁决语义：profile 在 OS 临时目录且 0600。
    }
  }

  /** 记录某次 wrap 的 profile 归属（键 = cwd + 命令原文）。 */
  private static trackArtifact(
    artifacts: Map<string, Set<string>>,
    command: string,
    cwd: string,
    profilePath: string,
  ): void {
    const key = MacOsSeatbeltSandbox.artifactKey(command, cwd);
    const profiles = artifacts.get(key) ?? new Set<string>();
    profiles.add(profilePath);
    artifacts.set(key, profiles);
  }

  /** 临时工件归属键（同一命令 + 同一 cwd 可能并发多次，故值是集合）。 */
  private static artifactKey(command: string, cwd: string): string {
    return `${cwd}\u0000${command}`;
  }

  /**
   * 构造期 best-effort 清扫：删除 tmpdir 下超过 1 小时的 `attestkern-seatbelt-*` 残留目录。
   *
   * 为什么要清扫：进程被强杀（或测试崩溃）会留下 profile 目录。清扫限制检查数量并吞掉
   * 所有错误——它是卫生措施，不是安全边界（profile 在 OS 临时目录且 0600）。
   * @returns 无返回值。
   */
  private static sweepStaleProfiles(): void {
    StaleTempSweep.sweep({
      root: tmpdir(),
      prefix: PROFILE_DIR_PREFIX,
      ageMs: STALE_PROFILE_AGE_MS,
      limit: STALE_SWEEP_LIMIT,
      kind: 'directory',
    });
  }

  /** 挂进程退出清理钩子（**静态单例**；每个实例不再各挂一个）。 */
  private static armExitCleanup(): void {
    if (MacOsSeatbeltSandbox.exitHookArmed) {
      return;
    }
    MacOsSeatbeltSandbox.exitHookArmed = true;
    process.once('exit', () => {
      for (const sandbox of MacOsSeatbeltSandbox.live) {
        sandbox.cleanup();
      }
    });
  }

  /** 暴露生成的 .sb profile 文本，便于测试断言隔离意图。
   * @param workspace profile 中唯一可写的子路径。
   * @returns seatbelt profile 文本。
   */
  public profileText(workspace: string): string {
    return this.buildProfile(workspace);
  }
}
