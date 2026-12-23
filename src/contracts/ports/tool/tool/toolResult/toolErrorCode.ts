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

/** 工具失败的机读分类（`ok:false` 时使用；由值表推导）。 */
export type ToolErrorCode = (typeof TOOL_ERROR_CODES)[number];
