import type { SandboxAction, SandboxDecision, SandboxPort } from '../../../contracts/ports/runtime/sandbox.ts';
import { CommandPolicy } from './commandPolicy.ts';
import { KernelTexts } from '../../util/kernelTexts.ts';

/** 策略沙箱选项。 */
export interface PolicySandboxOptions {
  /** 工作区根目录（路径白名单基准，越界即拒绝）。 */
  readonly workspaceRoot: string;
  /** 额外危险命令模式（合并进默认黑名单）。 */
  readonly extraPatterns?: readonly RegExp[];
}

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

  /**
   * @param options 策略沙箱选项（工作区根目录与额外危险模式）。
   */
  public constructor(options: PolicySandboxOptions) {
    this.policy = new CommandPolicy({
      workspaceRoot: options.workspaceRoot,
      reasonPrefix: KernelTexts.get('policySandbox.constructor.text.1'),
      guidance: true,
      extraPatterns: options.extraPatterns,
    });
  }

  /** 裁决动作。
   * @param action 待裁决的沙箱动作（命令或路径）。
   * @returns 决策结果：命令走黑名单、路径走白名单，命中即 fail-closed 拒绝。
   */
  public async check(action: SandboxAction): Promise<SandboxDecision> {
    return this.policy.check(action);
  }
}
