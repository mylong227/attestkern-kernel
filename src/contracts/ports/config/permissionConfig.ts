import type { PermissionRuleConfig } from './permissionRuleConfig.ts';
import type { PermissionRuleDecision } from './permissionRuleDecision.ts';

/**
 * 权限配置段（attestkern.json 的 `permission` 字段）。
 *
 * 用于把「多档权限」的参数级规则外置为可配置项：`rules` 与内置规则合并后交规则审批，
 * 使「拒绝任何含 `curl | sh` 的命令」这类策略无需改代码即可生效。
 *
 * 已从 `config/configFile.ts` 外迁到 ports/config：原文件退化为纯再导出桶，调用点零改动。
 */
export interface PermissionConfig {
  /** 用户自定义规则（与内置规则合并，聚合语义 deny 优先）。 */
  readonly rules?: readonly PermissionRuleConfig[];
  /**
   * 规则未命中时的默认裁决（缺省 **deny**，与 `RuleApproval` 构造缺省同源）。
   *
   * 2026-12-11 CR P1-5：此注释此前写「缺省 allow，保持既有零行为变更」，而实现缺省是 deny
   * ——两处口径相反。放行未命中请求等于把「白名单审批」变成「黑名单审批」，安全方向相反；
   * 需要放行语义的宿主必须显式写 `allow`。
   */
  readonly defaultDecision?: PermissionRuleDecision;
}
