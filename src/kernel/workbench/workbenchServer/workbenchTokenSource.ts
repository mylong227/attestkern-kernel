/**
 * 工作台令牌姿态的**来源三档**。
 *
 * - `'option'`：调用方显式传入 `workbench.token`；
 * - `'env'`：显式值缺省，回落 `ATTESTKERN_SERVE_TOKEN`；
 * - `'none'`：两处都没有 ⇒ 仅靠回环 Origin/Host 两道防线（安全告警的触发档）。
 *
 * 存在理由（R4/p08-4）：姿态文案与 `capabilities().securityPosture.workbenchToken`
 * 必须与**生效令牌**同源，而不是只看显式 option——env-only 部署此前会同时得到
 * 「无令牌」的假告警与 `workbenchToken: false` 的假审计。
 */
export type WorkbenchTokenSource = 'option' | 'env' | 'none';
