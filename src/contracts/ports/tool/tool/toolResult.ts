import type { FileAttachment } from '../../model/model.ts';
import type { ToolErrorCode } from "./toolResult/toolErrorCode.ts";
import type { ToolResultMachineFields } from "./toolResultMachineFields.ts";
export type { ToolResultMachineFields } from "./toolResultMachineFields.ts";

/** 工具执行结果。 */
export interface ToolResult {
  readonly callId: string;
  readonly ok: boolean;
  readonly output?: string | undefined;
  readonly error?: string | undefined;
  /**
   * 工具产出的**文件附件**（可选，P2-⑬）：供 `view_image` 这类「把字节交给模型」的工具使用。
   * 图片类附件由模型适配器作为图像理解；其余以文本说明注入模型上下文。
   *
   * 通道走向：工具结果事件 → 上下文组装器 → 模型消息。组装器会把它们作为**独立的一条
   * user 消息**追加在所有 tool 消息之后（而不是塞进 tool 消息内）——OpenAI 兼容端点不保证
   * tool 消息能携带分段内容，且把附件插在 tool 消息之间会破坏 tool_call 配对。
   */
  readonly files?: readonly FileAttachment[] | undefined;
  /**
   * 命令类工具的**真实退出码**（可选，2026-10-27）：仅当「子进程确实执行完」时由工具填写。
   *
   * 语义边界是**执行完成**而非成功：`exitCode !== 0` 表示命令跑完但返回非零——红测试、
   * `grep` 无命中、`git diff --exit-code` 等日常结果都属此类，**不是**工具健康失败；
   * 超时 / 被信号终止 / 进程起不来时子进程没有正常退出码，故**不填**此字段（仍算真实失败）。
   * 监督内核据此区分「命令结果」与「工具坏了」，避免一次红测试把会话推进 safe 自锁。
   *
   * R4/p03-2：本字段与 {@link errorCode} 必须由记录链透传进 `tool_result` 会话事件的
   * payload（{@link ToolResultMachineFields}）——面板/metrics 只读事件流，落不到事件里
   * 的机读字段等于不存在（旧实现在配对阶段整字段丢弃，红测试仍被记成工具故障）。
   */
  readonly exitCode?: number | undefined;
  /**
   * 失败的**机读错误码**（可选，2026-11-07 审计 P1-37）。
   *
   * 宪法第 6 条要求「问题码机读」：此前监督内核只能靠中文错误文案猜失败类型，
   * 文案一改分类就失效。新产出点应尽量填此字段；未填时下游仍可按文案兜底（兼容旧工具）。
   */
  readonly errorCode?: ToolErrorCode | undefined;
}

/**
 * 工具失败机读码**命名常量**（值表唯一来源，R4/p03-3）。
 *
 * 生产者引用常量（`TOOL_ERROR_CODE.timeout` 等）而不是字面量：改名时全链编译失败，
 * 也让「值表每个码至少一个生产者」成为可机检的登记（见
 * `tests/unit/toolErrorCodeProducers.test.ts`）。
 */
export const TOOL_ERROR_CODE = {
  /** 参数非法（解析失败/截断后被修复仍不可用）。 */
  invalidArguments: 'invalid-arguments',
  /** 策略拒绝（审批/计划/RBAC/委托/CTA）。 */
  policyDenial: 'policy-denial',
  /** OS 沙箱拒绝（执行期签名命中）。 */
  sandboxDenial: 'sandbox-denial',
  /** 看门狗超时（没有正常退出码 ⇒ 真实失败）。 */
  timeout: 'timeout',
  /** 工具执行抛错（进程起不来 / 内部错误）。 */
  executionError: 'execution-error',
  /** 路径不存在（ENOENT）：执行器据此做失败自纠，不再匹配中文文案。 */
  notFound: 'not-found',
} as const;

/** 工具失败机读码值表（唯一来源；顺序即公开枚举顺序）。 */
export const TOOL_ERROR_CODES = [
  TOOL_ERROR_CODE.invalidArguments,
  TOOL_ERROR_CODE.policyDenial,
  TOOL_ERROR_CODE.sandboxDenial,
  TOOL_ERROR_CODE.timeout,
  TOOL_ERROR_CODE.executionError,
  TOOL_ERROR_CODE.notFound,
] as const;
export type { ToolErrorCode } from "./toolResult/toolErrorCode.ts";
