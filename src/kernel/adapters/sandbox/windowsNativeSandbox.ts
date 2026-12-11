import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { SandboxAction } from '../../../contracts/ports/runtime/sandbox/sandboxAction.ts';
import type { SandboxDecision } from '../../../contracts/ports/runtime/sandbox/sandboxDecision.ts';
import type { SandboxPort } from '../../../contracts/ports/runtime/sandbox/sandboxPort.ts';
import { AttestCliLocator } from '../../native/attestCliLocator.ts';
import { RestrictedSandbox } from './restrictedSandbox.ts';
import type { WindowsNativeSandboxDeps } from "./windowsNativeSandbox/windowsNativeSandboxDeps.ts";
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';
export type { WindowsNativeSandboxDeps } from "./windowsNativeSandbox/windowsNativeSandboxDeps.ts";

/**
 * Windows 原生写隔离沙箱（TS 侧适配器）：裁决复用 `RestrictedSandbox`，执行交
 * `attestkern-cli sandbox run`（`WRITE_RESTRICTED` 令牌 + 工作区写入 SID）。命令文本落成临时文件，
 * 以 `--command-file` + `--command-sha256` 传入：Rust 侧读后先校验摘要再执行，防文件被替换。
 * 边界：ACL 写限制；读/网络不隔离，严格隔离选 container。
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

  /**
   * @param workspaceRoot 工作区根（唯一可写目录）。
   * @param deps 平台/定位器注入缝（缺省走真实平台与 attestkern-cli 定位器）。
   */
  public constructor(workspaceRoot: string, deps: WindowsNativeSandboxDeps = {}) {
    this.workspaceRoot = workspaceRoot;
    this.policy = new RestrictedSandbox({ workspaceRoot });
    this.platform = deps.platform ?? process.platform;
    this.locateCli = deps.locateCli ?? (() => AttestCliLocator.locate());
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
   * @param command 原始命令文本。
   * @param cwd 命令工作目录（保留签名；实际由外层执行器设为工作区）。
   * @returns 可交给 shell 执行器的包装命令。
   * @throws 非 Windows 或找不到 attestkern-cli 时抛出（fail-closed）。
   */
  public wrapCommand(command: string, cwd: string): string {
    if (this.platform !== 'win32') {
      throw new AttestError(ErrorCode.NOT_SUPPORTED, `windows-native 仅支持 Windows；其它平台请用 bwrap/seatbelt/unshare`);
    }
    const binary = this.locateCli();
    const sandboxDir = join(this.workspaceRoot, '.attestkern', 'sandbox');
    mkdirSync(sandboxDir, { recursive: true, mode: 0o700 });
    const hash = createHash('sha256').update(`${cwd}\0${command}`).digest('hex').slice(0, 16);
    // 随机后缀 + `wx`：文件名不可预测，且不跟随预放置的同名链接/文件（命令目录在模型可写区内）。
    const script = join(sandboxDir, `cmd-${hash}-${randomUUID().slice(0, 8)}.txt`);
    writeFileSync(script, command, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    WindowsNativeSandbox.trackScript(script);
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
   * Windows 命令行参数加引号（内部引号用双写转义，供 cmd 解析）。
   * @param value 原始参数。
   * @returns 双引号包裹的参数。
   */
  private static quote(value: string): string {
    return `"${value.replace(/"/gu, '""')}"`;
  }
}
