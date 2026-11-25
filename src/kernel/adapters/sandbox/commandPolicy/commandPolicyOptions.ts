import type { CommandRule } from "./commandRule.ts";

/** 命令策略选项（`PolicySandbox` / `RestrictedSandbox` 的参数化差异全部在这里）。 */
export interface CommandPolicyOptions {
  /** 工作区根目录（路径白名单基准，越界即拒绝）。 */
  readonly workspaceRoot: string;
  /**
   * 拒绝原因前缀（形如 `命中危险命令规则: `）。
   *
   * 为什么是选项：两个适配器的既有文案不同（policy 与 restricted 的拒绝原因都被测试/日志
   * 当作对外语义），收敛实现时**不得**顺手改文案，故把前缀参数化而不是二选一。
   */
  readonly reasonPrefix: string;
  /** 额外**正则**模式（用户扩展；追加在适配器规则之后）。 */
  readonly extraPatterns?: readonly RegExp[] | undefined;
  /** 适配器级附加规则（字符串或正则；插在默认规则之后、用户 `extraPatterns` 之前）。 */
  readonly extraRules?: readonly CommandRule[] | undefined;
  /**
   * 网络工具分类器：命中任一规则时若返回 true，拒绝归 `network` 类别（否则 `command`）。
   * 缺省不做网络分类（policy 档的历史行为）。
   */
  readonly networkClassifier?: ((command: string) => boolean) | undefined;
  /** 命中危险规则时是否追加 {@link CommandPolicy.guidanceFor} 的可行动提示（缺省 false）。 */
  readonly guidance?: boolean | undefined;
}
