import type { SandboxAction } from '../../../contracts/ports/runtime/sandbox/sandboxAction.ts';
import type { SandboxDecision } from '../../../contracts/ports/runtime/sandbox/sandboxDecision.ts';
import type { SandboxPort } from '../../../contracts/ports/runtime/sandbox/sandboxPort.ts';
import { CommandPolicy } from './commandPolicy.ts';
import type { PolicySandboxOptions } from './policySandboxOptions.ts';

export type { PolicySandboxOptions } from './policySandboxOptions.ts';

/**
 * 策略沙箱适配器：危险命令黑名单 + 工作区路径白名单，命中即拒绝（fail-closed）。
 *
 * 2026-11-08 审计 P2（第二份手写 ⇒ 一个共享类）：本类与 `RestrictedSandbox` 曾各持一份
 * `patterns` 数组、同一套 `checkCommand` 循环、同一份 `checkPath` 与 `guidanceFor`。现判定逻辑
 * 整体搬进 {@link CommandPolicy}，本类只保留「policy 档的参数组合」：默认黑名单 + 用户正则、
 * 追加可行动提示、不做网络分类（与历史行为一致）；文案前缀 `命中危险命令规则: ` 字节不变。
 */
export class PolicySandbox implements SandboxPort {
  /** 适配器名，与端口契约一致：固定为 'policy'。 */
  public readonly name = 'policy';

  /** 命令策略（黑名单 + 路径白名单的唯一实现）。 */
  private readonly policy: CommandPolicy;
  private readonly allowCommands: boolean;
  /** 原始选项（rescope 用：同策略、换根）。 */
  private readonly options: PolicySandboxOptions;

  /**
   * @param options 策略沙箱选项（工作区根目录与额外危险模式）。
   */
  public constructor(options: PolicySandboxOptions) {
    this.options = options;
    this.allowCommands = options.allowCommands !== false;
    this.policy = new CommandPolicy({
      workspaceRoot: options.workspaceRoot,
      reasonPrefix: `命中危险命令规则: `,
      guidance: true,
      extraPatterns: options.extraPatterns,
    });
  }

  /**
   * 以新的工作区根重建同一策略（子代理/隔离工作流）。
   * @param workspaceRoot 新根。
   * @returns 绑定新根的 PolicySandbox。
   */
  public rescope(workspaceRoot: string): SandboxPort {
    return new PolicySandbox({ ...this.options, workspaceRoot });
  }

  /** 裁决动作。
   * @param action 待裁决的沙箱动作（命令或路径）。
   * @returns 决策结果：命令走黑名单、路径走白名单，命中即 fail-closed 拒绝。
   */
  public async check(action: SandboxAction): Promise<SandboxDecision> {
    if (action.kind === 'command' && !this.allowCommands) {
      return { allowed: false, category: 'os', reason: '缺少系统沙箱，默认禁用命令执行。请显式配置命令沙箱。' };
    }
    return this.policy.check(action);
  }
}
