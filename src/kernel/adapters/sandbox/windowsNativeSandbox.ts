import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SandboxAction } from '../../../contracts/ports/runtime/sandbox/sandboxAction.ts';
import type { SandboxDecision } from '../../../contracts/ports/runtime/sandbox/sandboxDecision.ts';
import type { SandboxPort } from '../../../contracts/ports/runtime/sandbox/sandboxPort.ts';
import { AttestCliLocator } from '../../native/attestCliLocator.ts';
import { RestrictedSandbox } from './restrictedSandbox.ts';
import { SandboxWritableRoot } from './sandboxWritableRoot.ts';
import { StaleTempSweep } from './staleTempSweep.ts';
import type { WindowsNativeSandboxDeps } from "./windowsNativeSandbox/windowsNativeSandboxDeps.ts";
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';
export type { WindowsNativeSandboxDeps } from "./windowsNativeSandbox/windowsNativeSandboxDeps.ts";

/** 命令文件目录（OS 临时目录；不在模型可写的工作区内）。 */
const SCRIPT_DIR = join(tmpdir(), 'attestkern-win-sandbox');

/** 命令文件名前缀。 */
const SCRIPT_PREFIX = 'cmd-';

/** 构造期清扫的陈旧阈值：超过 1 小时的命令文件视为残留。 */
const STALE_SCRIPT_AGE_MS = 60 * 60 * 1000;

/** 构造期最多检查的候选文件数（bounded）。 */
const STALE_SWEEP_LIMIT = 256;

/**
 * Windows 原生写隔离沙箱（TS 侧适配器）：裁决复用 `RestrictedSandbox`，执行交
 * `attestkern-cli sandbox run`（`WRITE_RESTRICTED` 令牌 + 工作区写入 SID）。命令文本落成临时文件，
 * 以 `--command-file` + `--command-sha256` 传入：Rust 侧读后先校验摘要再执行，防文件被替换。
 * 边界：ACL 写限制；读/网络不隔离，严格隔离选 container。
 *
 * 2026-12-12 CR R4/p22-4：`cwd` 必须落在构造期工作区内（词法 + realpath），越界 fail-closed。
 * 2026-12-12 CR R4/p22-5：命令文件不再写进工作区（模型/仓库工具读不到命令原文），
 * 且命令结束后由执行层调用 {@link releaseWrappedCommand} 立即删除；进程退出钩子只注册一次，
 * 构造期清扫上次强杀残留。
 */
export class WindowsNativeSandbox implements SandboxPort {
  /** 待清理的命令文件（进程退出时删除；Windows 无 delete-on-close 语义）。 */
  private static readonly pendingScripts = new Set<string>();
  /** 是否已注册退出清理（只注册一次）。 */
  private static cleanupRegistered = false;

  /**
   * 登记命令文件并在首次使用时注册退出清理。
   * @param script 命令文件绝对路径。
   * @returns 无返回值。
   */
  private static trackScript(script: string): void {
    WindowsNativeSandbox.pendingScripts.add(script);
    if (WindowsNativeSandbox.cleanupRegistered) return;
    WindowsNativeSandbox.cleanupRegistered = true;
    process.once('exit', () => {
      // 集成边界：退出钩子只在进程真正退出时执行；清理逻辑由 cleanupPendingScripts 直接覆盖。
      /* v8 ignore next 1 */
      WindowsNativeSandbox.cleanupPendingScripts();
    });
  }

  /**
   * 删除全部待清理命令文件（进程退出钩子调用；独立成方法以便单测直接驱动）。
   * @returns 无返回值
   */
  private static cleanupPendingScripts(): void {
    for (const file of WindowsNativeSandbox.pendingScripts) {
      try {
        unlinkSync(file);
      } catch {
        /* 已删/不可删：退出阶段不抛。 */
      }
    }
    WindowsNativeSandbox.pendingScripts.clear();
  }

  /** 端口名（与 profile 一致）。 */
  public readonly name = 'windows-native';

  /** 工作区根（唯一可写目录）。 */
  private readonly workspaceRoot: string;
  /** 裁决器：策略面与 restricted 完全同源。 */
  private readonly policy: RestrictedSandbox;
  /** 平台（可注入，便于在非 Windows 上验证包装命令）。 */
  private readonly platform: NodeJS.Platform;
  /** attestkern-cli 定位器（可注入，避免判据依赖本机二进制）。 */
  private readonly locateCli: () => string;
  /** 本实例产生的命令文件归属（键 = cwd + 命令原文，供命令结束释放）。 */
  private readonly artifacts = new Map<string, Set<string>>();

  /**
   * @param workspaceRoot 工作区根（唯一可写目录）。
   * @param deps 平台/定位器注入缝（缺省走真实平台与 attestkern-cli 定位器）。
   */
  public constructor(workspaceRoot: string, deps: WindowsNativeSandboxDeps = {}) {
    this.workspaceRoot = workspaceRoot;
    this.policy = new RestrictedSandbox({ workspaceRoot });
    this.platform = deps.platform ?? process.platform;
    this.locateCli = deps.locateCli ?? (() => AttestCliLocator.locate());
    WindowsNativeSandbox.sweepStaleScripts();
  }

  /**
   * 以新的工作区根重建同一策略（子代理/隔离工作流）。
   * @param workspaceRoot 新根。
   * @returns 绑定新根的 sandbox。
   */
  public rescope(workspaceRoot: string): SandboxPort {
    return new WindowsNativeSandbox(workspaceRoot, { platform: this.platform, locateCli: this.locateCli });
  }

  /**
   * 策略裁决（与 restricted 同口径）。
   * @param action 待裁决动作。
   * @returns 允许 / 拒绝。
   */
  public async check(action: SandboxAction): Promise<SandboxDecision> {
    return this.policy.check(action);
  }

  /**
   * 把命令包装成原生写隔离启动器调用。
   *
   * 命令原文写进 **OS 临时目录**（`attestkern-win-sandbox`）而不是工作区：早先落在
   * `<workspace>/.attestkern/sandbox/`，长驻 serve 会把每条命令原文（含 `git clone https://user:token@…`）
   * 长期留在模型可读的仓库里。
   * @param command 原始命令文本。
   * @param cwd 命令工作目录（必须是工作区内路径，用于命令文件归属键与摘要；越界 fail-closed）。
   * @returns 可交给 shell 执行器的包装命令。
   * @throws 非 Windows、cwd 越界或找不到 attestkern-cli 时抛出（fail-closed）。
   */
  public wrapCommand(command: string, cwd: string): string {
    if (this.platform !== 'win32') {
      throw new AttestError(ErrorCode.NOT_SUPPORTED, `windows-native 仅支持 Windows；其它平台请用 bwrap/seatbelt/unshare`);
    }
    const writable = SandboxWritableRoot.requireInside(this.workspaceRoot, cwd);
    const binary = this.locateCli();
    mkdirSync(SCRIPT_DIR, { recursive: true, mode: 0o700 });
    const hash = createHash('sha256').update(`${writable}\0${command}`).digest('hex').slice(0, 16);
    // 随机后缀 + `wx`：文件名不可预测，且不跟随预放置的同名链接/文件。
    const script = join(SCRIPT_DIR, `${SCRIPT_PREFIX}${hash}-${randomUUID().slice(0, 8)}.txt`);
    writeFileSync(script, command, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    WindowsNativeSandbox.trackScript(script);
    this.trackArtifact(command, cwd, script);
    const commandSha256 = createHash('sha256').update(command, 'utf8').digest('hex');
    return [
      WindowsNativeSandbox.quote(binary),
      'sandbox',
      'run',
      '--workspace',
      WindowsNativeSandbox.quote(this.workspaceRoot),
      '--command-file',
      WindowsNativeSandbox.quote(script),
      '--command-sha256',
      WindowsNativeSandbox.quote(commandSha256),
    ].join(' ');
  }

  /**
   * 命令结束即释放本次调用的命令文件（幂等；2026-12-12 CR R4/p22-5）。
   * @param command 传给 `wrapCommand` 的原始命令文本。
   * @param cwd 传给 `wrapCommand` 的工作目录。
   * @returns 无返回值。
   */
  public releaseWrappedCommand(command: string, cwd: string): void {
    const key = WindowsNativeSandbox.artifactKey(command, cwd);
    const scripts = this.artifacts.get(key);
    this.artifacts.delete(key);
    if (scripts === undefined) {
      return;
    }
    for (const script of scripts) {
      WindowsNativeSandbox.removeScript(script);
    }
  }

  /**
   * 删除本实例仍持有的命令文件（实例/运行时收尾；幂等）。
   * @returns 无返回值。
   */
  public dispose(): void {
    for (const scripts of this.artifacts.values()) {
      for (const script of scripts) {
        WindowsNativeSandbox.removeScript(script);
      }
    }
    this.artifacts.clear();
  }

  /** 删除一个命令文件并从全局待清理集合摘除（失败静默）。 */
  private static removeScript(script: string): void {
    WindowsNativeSandbox.pendingScripts.delete(script);
    try {
      unlinkSync(script);
    } catch {
      // 已被删除/被占用：退出钩子还会兜底，不改变命令结果。
    }
  }

  /** 记录某次 wrap 的命令文件归属（键 = cwd + 命令原文）。 */
  private trackArtifact(command: string, cwd: string, script: string): void {
    const key = WindowsNativeSandbox.artifactKey(command, cwd);
    const scripts = this.artifacts.get(key) ?? new Set<string>();
    scripts.add(script);
    this.artifacts.set(key, scripts);
  }

  /** 临时工件归属键（同一命令 + 同一 cwd 可能并发多次，故值是集合）。 */
  private static artifactKey(command: string, cwd: string): string {
    return `${cwd}\u0000${command}`;
  }

  /** 构造期 best-effort 清扫上次强杀残留的命令文件。 */
  private static sweepStaleScripts(): void {
    StaleTempSweep.sweep({
      root: SCRIPT_DIR,
      prefix: SCRIPT_PREFIX,
      ageMs: STALE_SCRIPT_AGE_MS,
      limit: STALE_SWEEP_LIMIT,
      kind: 'file',
    });
  }

  /**
   * Windows 命令行参数加引号（内部引号用双写转义，供 cmd 解析）。
   * @param value 原始参数。
   * @returns 双引号包裹的参数。
   */
  private static quote(value: string): string {
    return `"${value.replace(/"/gu, '""')}"`;
  }
}
