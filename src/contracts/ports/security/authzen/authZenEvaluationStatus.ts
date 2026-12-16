/**
 * 求值状态：必须显式区分「未匹配」与「评估出错」——Cedar 等引擎的 skip-on-error
 * 会把表达式异常静默当未匹配，从而放行；这里出错一律走 fail-closed。
 */
export type AuthZenEvaluationStatus = 'matched' | 'not-applicable' | 'error';
