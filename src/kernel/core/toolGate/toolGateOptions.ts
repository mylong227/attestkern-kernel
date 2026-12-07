import type { ApprovalPort } from "../../../contracts/ports/runtime/approval.ts";
import type { EscalationPort } from "../../../contracts/ports/runtime/escalation.ts";
import type { PlanPort } from "../../../contracts/ports/runtime/plan.ts";
import type { SandboxPort } from "../../../contracts/ports/runtime/sandbox.ts";
import type { SupervisorPort } from "../../../contracts/ports/runtime/supervisor.ts";
import type { RolePolicyPort } from "../../../contracts/ports/security/rolePolicy.ts";

/** 工具门禁装配项（显式命名，杜绝布尔位/位置参数错位）。 */
export interface ToolGateOptions {
  /** 审批端口：策略层裁决（auto/rules/plan 白名单），deny 不升级直接拒绝。 */
  readonly approvals: ApprovalPort;
  /** 基础沙箱端口：OS 层能力裁决（文件读/写/命令）。 */
  readonly sandbox: SandboxPort;
  /** 计划端口（可选）：plan mode 读取计划状态做写类拦截。 */
  readonly plan?: PlanPort | undefined;
  /** 是否处于计划模式：开启时写类工具在计划获批前一律拦截。缺省 false。 */
  readonly planMode?: boolean | undefined;
  /** 升级审批端口（#G3/G4）：仅沙箱拒绝时咨询；审批策略拒绝不升级，避免绕过既定策略。 */
  readonly escalation?: EscalationPort | undefined;
  /** 提权后的复核沙箱（缺省 fail-closed 拒绝升级；组合根注入收紧后的沙箱）。 */
  readonly elevatedSandbox?: SandboxPort | undefined;
  /** 航天级监督内核（I-P0-3，可选）：最高优先级确定性否决，置于审批/沙箱/计划门禁之前。 */
  readonly supervisor?: SupervisorPort | undefined;
  /**
   * 角色策略（F3 RBAC-lite，可选）：**第三道门**，与审批（单次是否放行）/沙箱（OS 层能力）正交。
   * 缺省 undefined ⇒ 完全跳过（零行为变更）。
   */
  readonly rolePolicy?: RolePolicyPort | undefined;
  /** 当前角色名（与 `rolePolicy` 同时给出才生效；缺省 undefined ⇒ 不判角色）。 */
  readonly role?: string | undefined;
  /** 审批等待上限（毫秒；端口不返回按拒绝处理）。缺省 5 分钟。 */
  readonly approvalTimeoutMs?: number | undefined;
  /**
   * 审批等待超时的处置（R1 一等 interrupt/resume）：缺省 `'deny'`（fail-closed 拒绝，
   * 行为不变）；`'suspend'` 时超时抛 {@link ApprovalSuspendedError}——回合挂起，
   * 宿主可经 `resume` 注入结论续跑。挂起是显式 opt-in，不改变既有缺省。
   */
  readonly onApprovalTimeout?: 'deny' | 'suspend' | undefined;
}
