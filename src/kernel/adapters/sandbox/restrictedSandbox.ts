import type { SandboxAction } from '../../../contracts/ports/runtime/sandbox/sandboxAction.ts';
import type { SandboxDecision } from '../../../contracts/ports/runtime/sandbox/sandboxDecision.ts';
import type { SandboxPort } from '../../../contracts/ports/runtime/sandbox/sandboxPort.ts';
import { CommandPolicy } from './commandPolicy.ts';
import type { RestrictedSandboxOptions } from "./restrictedSandbox/restrictedSandboxOptions.ts";
export type { RestrictedSandboxOptions } from "./restrictedSandbox/restrictedSandboxOptions.ts";

/**
 * 受限 profile 额外规则：网络外联 + 提权 + 持久化 + 权限篡改（比 policy 更严）。
 *
 * 网络一段原先只封 `curl|wget|nc|ssh|scp`，Windows/macOS 自带的 LOLBIN 下载器与
 * `powershell Invoke-WebRequest`、`git clone`、`pip` 全部不在表内 —— 「restricted = 断网」
 * 这一保证因此不成立（2026-10-01 审计）。此处把已知的带外下载通道一并收口。
 */
const EXTRA_RESTRICTED: readonly RegExp[] = [
  // ── 网络外联工具 ────────────────────────────────────────────────────
  /\bcurl\b/i,
  /\bwget\b/i,
  /\bnc\b|\bncat\b/i,
  /\bssh\b/i,
  /\bscp\b/i,
  /\brsync\b/i,
  // Windows LOLBIN 下载器：certutil / bitsadmin 是系统标配，绕过 curl 黑名单的正门。
  /\bcertutil\b/i,
  /\bbitsadmin\b/i,
  /\brundll32\b/i,
  /\bmsiexec\b/i,
  // PowerShell 下载别名（iwr / Invoke-WebRequest / curl 别名）。
  /\b(?:iwr|invoke-webrequest|invoke-restmethod)\b/i,
  // 包管理器与 VCS：postinstall / hook 可携带任意执行，属外联 + 执行双通道。
  /\bgit\b[\s\S]*?\bclone\b/i,
  /\b(?:npm|yarn|pnpm|pip|pip3)\b[\s\S]*?\b(?:install|i)\b/i,
  // ── 提权 ────────────────────────────────────────────────────────────
  /\bsudo\b/i,
  /\bsu\b[\s\S]*?-\s/i,
  /\b(?:runas|takeown|icacls|attrib)\b/i,
  // ── 权限与所有权篡改 ────────────────────────────────────────────────
  // 原先是 `chmod\s+777`，`chmod -R 777` 中间夹 `-R` 即不命中。
  /\bchmod\b[\s\S]*?\b777\b/i,
  /\bchown\b[\s\S]*?-r\b/i,
  // ── 持久化 / 计划任务 ───────────────────────────────────────────────
  /\b(?:schtasks|at|sc)\b[\s\S]*?\b(?:create|delete)\b/i,
  /\breg\b[\s\S]*?\badd\b/i,
  /\bcrontab\b/i,
  // ── 资源破坏 ────────────────────────────────────────────────────────
  /:\s*\(\s*\)\s*\{/i, // fork bomb
  /\bmkfs\b/i,
  /\bdd\s+if=/i,
];

/** 网络外联工具（命中任一规则时用于把拒绝归到 `network` 类别）。 */
const NETWORK_TOOL = /\b(?:curl|wget|nc|ncat|ssh|scp)\b/iu;

/**
 * 受限沙箱适配器：policy 全部规则 + 网络外联/提权命令黑名单，命中即拒绝（fail-closed）。
 *
 * 2026-11-08 审计 P2（第二份手写 ⇒ 一个共享类）：本类原先与 `PolicySandbox` 各自实现
 * `patterns` 数组、`checkCommand` 循环与 `checkPath`（并已漂移：只有本类做网络分类、只有 policy
 * 追加提示）。现判定逻辑收敛到 {@link CommandPolicy}，本类只提供「restricted 档的参数组合」：
 * 默认黑名单 + {@link EXTRA_RESTRICTED} + 用户正则，网络分类开启，提示关闭——文案前缀
 * `受限沙箱命中规则: ` 与类别（`network` / `command`）字节不变。
 */
export class RestrictedSandbox implements SandboxPort {
  /** 适配器名，与端口契约一致：固定为 'restricted'。 */
  public readonly name = 'restricted';

  /** 命令策略（强化黑名单 + 网络分类 + 路径白名单的唯一实现）。 */
  private readonly policy: CommandPolicy;

  /**
   * @param options 受限沙箱选项（工作区根目录与额外危险模式）。
   */
  public constructor(options: RestrictedSandboxOptions) {
    this.policy = new CommandPolicy({
      workspaceRoot: options.workspaceRoot,
      reasonPrefix: `受限沙箱命中规则: `,
      extraRules: EXTRA_RESTRICTED,
      networkClassifier: (command) => RestrictedSandbox.isNetworkCommand(command),
      guidance: false,
      extraPatterns: options.extraPatterns,
    });
  }

  /** 裁决动作。
   * @param action 待裁决的沙箱动作（命令或路径）。
   * @returns 决策结果：命令走强化黑名单、路径走白名单，命中即 fail-closed 拒绝。
   */
  public async check(action: SandboxAction): Promise<SandboxDecision> {
    return this.policy.check(action);
  }

  /**
   * 命令是否属网络外联工具（决定拒绝类别，不决定拦不拦）。
   * @param command 原始命令串。
   * @returns 命中 `curl|wget|nc|ncat|ssh|scp` 时为 true。
   */
  private static isNetworkCommand(command: string): boolean {
    return NETWORK_TOOL.test(command);
  }
}
