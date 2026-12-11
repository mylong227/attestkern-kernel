import type { AcpElicitationRequest, AcpElicitationResponse, AcpPermissionOutcome, AcpPermissionRequest } from "../acpProtocol.ts";

/**
 * ACP 提问上行（2026-11-01 接线收口；2026-11-02 补 elicitation）。
 *
 * 三种题型走两条原语，**不伪装**能力：
 * - 单选题 → `session/request_permission`（协议唯一的单选点选原语）；
 * - 多选 / 开放题 → `elicitation/create`（ACP v1 稳定原语，form 模式）；
 *   仅当 Client 在 initialize 里显式声明 `elicitation.form` 时才走这条路；
 * - 客户端没有 form 能力时，多选 / 开放题**显式失败**（R17，PLAN-2026-11-M E8）：
 *   静默空选择会让模型误以为用户交了空选；抛错让模型可行动（改问单选题）。
 *
 * ## 为什么是 request_permission + elicitation
 *
 * `request_permission` 只能回传一个 optionId，用来承载多选/自由文本会歪曲语义；
 * ACP v1 的 elicitation form 支持 `type: 'array'`（多选）与 `type: 'string'`（开放题），
 * 正好覆盖 `ask_user` 的两种剩余题型。schema 只用扁平原语，不请求任何敏感字段。
 *
 * 超时 / 会话取消（registry 的 request id 追踪使 cancel 能顺带收掉在途提问）→
 * `cancelled` / `cancel` → 空选择，与无人值守兜底同语义。
 */

/** AcpServer 注入给本类的原语（全部是对既有机制的薄封装）。 */
export interface AcpQuestionUplinkDeps {
  /** 权限上行等待上限（毫秒；0 = 不限时，与审批口径一致）。 */
  readonly timeoutMs: number;
  /** Client 是否声明了 elicitation form 能力。 */
  readonly supportsElicitationForm: boolean;
  /** 分配一个 JSON-RPC 请求 id（与服务端请求共用同一 id 空间，响应路由才可达）。 */
  readonly allocateId: () => number;
  /** 发出 session/request_permission 请求。 */
  readonly sendRequest: (id: number, permission: AcpPermissionRequest) => void;
  /** 发出 elicitation/create 请求。 */
  readonly sendElicitation: (id: number, request: AcpElicitationRequest) => void;
  /**
   * 登记等待中的权限请求（服务端 pending 表；onClientResponse 按 id 兑现）。
   * `timeout` 的「刻意不 unref」语义由服务端表负责，本类只组装。
   */
  readonly registerPending: (id: number, resolve: (outcome: AcpPermissionOutcome) => void) => void;
  /** 登记等待中的 elicitation 请求。 */
  readonly registerElicitationPending: (
    id: number,
    resolve: (response: AcpElicitationResponse) => void,
  ) => void;
  /** 登记进会话的在途权限 id 表（使 session/cancel 能顺带收掉在途提问）。 */
  readonly trackPermission: (sessionId: string, id: number) => void;
  /** 移出在途权限 id 表。 */
  readonly untrackPermission: (sessionId: string, id: number) => void;
}
