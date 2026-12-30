/**
 * CapFlow 确认门的裁决来源标注（`ApprovalRequest.source` 的**取值单一来源**）。
 *
 * 2026-12-12 CR5 R4/p11-3：共形放行装饰器（`CalibratedApprovalPort`）必须**跳过**
 * 这类请求——统计放行只适用于门禁侧的常规审批；CapFlow 确认门是污点绝对面，只能由
 * 真人/宿主裁决。来源标注此前是两处字面量（本文件注释 + 两个实现），改一处漏一处。
 */
export const APPROVAL_SOURCE_CAPFLOW_CONFIRM = 'capflow-confirm';

/** 审批请求。 */
export interface ApprovalRequest {
  /** 旧审批不得在组织发布切换后命中。 */
  readonly organization?: import('../../security/authzen/organizationPolicyReference.ts').OrganizationPolicyReference | undefined;
  readonly sessionId: string;
  /**
   * 工具调用 id（可选，M47）：共形放行证据按它归属到执行前决策记录。
   * 旧调用方不传时，证据通道按「无 callId」处理（不产生 AAT 共形字段），行为不变。
   */
  readonly callId?: string | undefined;
  readonly toolName: string;
  readonly target: string;
  /**
   * 工具入参（可选，2026-11-01）：随审批上行下发，让审批弹窗能看到「到底要执行什么」——
   * 此前只有 toolName + target，用户在盲审（前端 ApprovalModal 的 args 渲染分支一直是死的）。
   * 载荷体积由服务端桥截断（serverEventBridge 的 argsPayloadOf，8KiB 上限）。
   */
  readonly args?: Record<string, unknown> | undefined;
  /**
   * 裁决来源标注（可选，M99 review-r14 P1-2）：`'capflow-confirm'` = CapFlow 确认门
   * 发起的裁决——CachedApproval 组合下**旁路缓存**（per-call 确认不得退化为一劳永逸的
   * per-rule 放行），宿主 UI 可据此区分「门禁审批」与「确认门」两类弹框。
   * 缺省 undefined = 普通门禁审批（缓存语义不变）。
   */
  readonly source?: string | undefined;
}
