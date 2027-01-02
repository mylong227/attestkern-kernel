import type { ApprovalPort } from '../../../contracts/ports/runtime/approval/approvalPort.ts';
import type { EscalationPort } from '../../../contracts/ports/runtime/escalation/escalationPort.ts';
import type { PlanPort } from '../../../contracts/ports/runtime/plan/planPort.ts';
import type { SandboxPort } from '../../../contracts/ports/runtime/sandbox/sandboxPort.ts';
import type { SupervisorPort } from '../../../contracts/ports/runtime/supervisor/supervisorPort.ts';
import type { RolePolicyPort } from '../../../contracts/ports/security/rolePolicy/rolePolicyPort.ts';
import type { SkillPreapprovalPort } from "../../../contracts/ports/security/skillPreapprovalPort.ts";
import type { AuthZenPolicyEvaluator } from '../../../contracts/ports/security/authzen/authZenPolicyEvaluator.ts';
import type { ToolIntentPolicyPort } from '../../../contracts/ports/security/toolIntent/toolIntentPolicyPort.ts';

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
  /**
   * 审批等待上限（毫秒；端口不返回按拒绝处理）。缺省 5 分钟。
   *
   * **单一来源**（R4/p11-4）：门禁审批、升级审批与 CapFlow 确认门都读这份配置——确认门经
   * `ToolGatePort.approvalTimeoutMs` 取生效值，不再自持硬编码默认。`<= 0` 表示不按时间拒绝
   * （只等裁决），三条等待路径语义一致。
   */
  readonly approvalTimeoutMs?: number | undefined;
  /** 超时缺省 deny；显式 suspend 时通过 resumeSuspended 恢复，不改变其它门禁。 */
  readonly onApprovalTimeout?: 'deny' | 'suspend' | undefined;
  /**
   * 挂起审批的恢复有效期（毫秒，SA-02，可选）：挂起项携带 `expiresAtMs = 挂起时刻 + 该值`，
   * 逾期后恢复入口拒绝该决定（授权语境过期，须重新审批）。缺省 24h；`<= 0` 不设有效期。
   */
  readonly approvalResumeTtlMs?: number | undefined;
  /**
   * 技能预授权（R7 / SEP-2640 `allowed-tools`，可选）：受信技能（`bundled`）声明的工具
   * **免人工审批**，但角色 / 计划态 / 沙箱裁决照常执行；每次放行记 `approval-preapproved` 审计。
   * 缺省 undefined ⇒ 零行为变更（声明了也不会少一次弹框）。
   */
  readonly skillPreapproval?: SkillPreapprovalPort | undefined;
  /** AuthZEN 运行时策略组合器（可选）：外部 PDP 只在全部内置门禁之外追加收紧。 */
  readonly authZenPolicy?: AuthZenPolicyEvaluator | undefined;
  /**
   * 工具意图策略（阶段4-d-7，可选）：由组合根按注入 mode 构造，门禁只认端口。
   * 缺省 undefined ⇒ 策略关闭（全放行，与 `mode=off` 同语义，零行为变更）。
   */
  readonly intentPolicy?: ToolIntentPolicyPort | undefined;
}
