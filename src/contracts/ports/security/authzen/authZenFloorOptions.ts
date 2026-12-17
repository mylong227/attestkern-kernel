import type { AuthZenFloorMode } from './authZenFloorMode.ts';

/** floor 组合器选项：`onExternalError` 只能是 `deny` / `ask`，绝不提供 `permit` 选项。 */
export interface AuthZenFloorOptions {
  /** 执行模式，缺省 `enforce`。 */
  readonly mode?: AuthZenFloorMode | undefined;
  /**
   * 外部 PDP 评估出错时的回退决定；缺省 `deny`。
   * 允许 `ask`（进人工审批）但绝不自动放行。
   */
  readonly onExternalError?: 'deny' | 'ask' | undefined;
  /** 组合器标识（写入审计理由），缺省 `authzen-floor`。 */
  readonly name?: string | undefined;
  /** 外部 PDP 必须回报此策略包 SHA-256（缺省按严格模式要求）。 */
  readonly expectedPolicyHash?: string | undefined;
}
