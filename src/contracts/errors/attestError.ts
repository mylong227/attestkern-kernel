/**
 * 集中错误码目录（#P2，面向成熟 harness 的 error catalog）。
 *
 * 位置口径（2026-11-06，M12 架构收口）：本文件是**契约层**的稳定错误目录——
 * `AttestError` 是所有可分类错误的基类，公开面经 `contracts/index.ts` 与顶层
 * `src/attestError.ts`（兼容再导出）暴露。放在 contracts 里是为了让「错误码」成为
 * 依赖图上的叶子：内核/协议层都向它单向依赖，不再出现 `contracts → 根实现` 的回指。
 *
 * 约定：新增错误码请**追加**到 `ErrorCode`，勿修改既有值（避免破坏上游契约与日志查询）。
 */

/** 稳定错误码（字符串常量）。 */
export const ErrorCode = {
  /** 配置严格校验失败（未知 key / 类型 / 枚举越界）。 */
  CONFIG_ERROR: 'CONFIG_ERROR',
  /** 模型调用失败（HTTP/网络层）。 */
  MODEL_CALL_ERROR: 'MODEL_CALL_ERROR',
  /** 成本硬预算耗尽熔断。 */
  BUDGET_EXCEEDED: 'BUDGET_EXCEEDED',
  /** 下游连续失败达阈值后熔断开路（故障熔断，冷却期内快速失败）。 */
  CIRCUIT_OPEN: 'CIRCUIT_OPEN',
  /** 插件权限未在白名单内被拒。 */
  PERMISSION_DENIED: 'PERMISSION_DENIED',
  /** 工作流 DAG 存在环。 */
  WORKFLOW_CYCLE: 'WORKFLOW_CYCLE',
  /** 工作流定义非法（如 maxConcurrency 非 ≥1 的整数）：fail-closed 拒绝，不静默降级。 */
  WORKFLOW_SPEC: 'WORKFLOW_SPEC',
  /** 原生内核未加载（.node 未构建或加载失败）。 */
  NATIVE_KERNEL_UNAVAILABLE: 'NATIVE_KERNEL_UNAVAILABLE',
  /** 网络外联被 SSRF / 白名单策略拒绝。 */
  EGRESS_BLOCKED: 'EGRESS_BLOCKED',
  /** 媒体容器损坏或不符合格式规范（动画 GIF 解码、媒体字节结构校验失败）。 */
  MEDIA_FORMAT_ERROR: 'MEDIA_FORMAT_ERROR',
  /** 资源已存在（重复创建/注册）。 */
  ALREADY_EXISTS: 'ALREADY_EXISTS',
  /** 状态冲突（并发/顺序不满足）。 */
  CONFLICT: 'CONFLICT',
  /** 依赖未配置/未启用。 */
  NOT_CONFIGURED: 'NOT_CONFIGURED',
  /** 内核内部错误（非用户输入问题，需带上下文排查）。 */
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  /** 能力/特性未实现或不受支持。 */
  NOT_SUPPORTED: 'NOT_SUPPORTED',
  /** 完整性/签名/指纹校验失败（不可信输入）。 */
  VERIFICATION_FAILED: 'VERIFICATION_FAILED',
  /** 网络层失败（连接/解析/传输）。 */
  NETWORK_ERROR: 'NETWORK_ERROR',
  /** 资源不存在（文件/会话/服务等）。 */
  NOT_FOUND: 'NOT_FOUND',
  /** 依赖尚未就绪（未连接/未初始化/已关闭）。 */
  NOT_READY: 'NOT_READY',
  /** 超过容量/长度/数量上限。 */
  LIMIT_EXCEEDED: 'LIMIT_EXCEEDED',
  /** 调用参数非法（越界/形状不符），且无法归入更具体类别。 */
  INVALID_ARGUMENT: 'INVALID_ARGUMENT',
  /** 路径越出工作区（含链接/联结解析后的真实路径越界）。 */
  PATH_OUTSIDE_WORKSPACE: 'PATH_OUTSIDE_WORKSPACE',
  /** 同一会话已有回合在跑：拒绝并发执行。 */
  SESSION_BUSY: 'SESSION_BUSY',
  /** 会话存档损坏（含不可解析事件），拒绝在损坏链上继续。 */
  STORAGE_CORRUPT: 'STORAGE_CORRUPT',
  /** 操作超时（可按超时语义重试/降级）。 */
  TIMEOUT: 'TIMEOUT',
  /** 回合挂起等待外部裁决（审批/提问/提权）——不是错误完成态，是 interrupt/resume 控制流信号。 */
  TURN_SUSPENDED: 'TURN_SUSPENDED',
  /** 回合未写入历史，须显式选择已保存的版本或新建会话。 */
  TURN_NOT_SAVED: 'TURN_NOT_SAVED',
  /** 恢复命令非法（requestId 不存在 / resumeToken 不符 / override 缺参数 / 会话已漂移）。 */
  RESUME_INVALID: 'RESUME_INVALID',
  /**
   * 未分类错误（**最后手段**）：新代码必须优先选用上面的语义码；
   * 仅当失败既非输入/权限/状态问题、也无法归入内部错误分类时使用。
   */
  UNKNOWN: 'UNKNOWN',
} as const;
import type { ErrorCodeValue } from "./attestError/errorCodeValue.ts";
export type { ErrorCodeValue } from "./attestError/errorCodeValue.ts";

/** 带稳定错误码的基础错误类：所有可分类错误应继承它。 */
export class AttestError extends Error {
  /** 稳定错误码（跨组件可关联、可查询）。 */
  public readonly code: ErrorCodeValue;

  public constructor(code: ErrorCodeValue, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = this.constructor.name;
    this.code = code;
  }
}
