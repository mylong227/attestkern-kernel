import type { ResolvedContextPolicy } from '../../contracts/ports/config/resolvedContextPolicy.ts';
import type { RetrievalContextPolicy } from '../../contracts/ports/context/retrievalContextPort/retrievalContextPolicy.ts';

/**
 * 配置解析结果的确定性缺省快照（阶段4-d-6-a，ADR-007 第 3 类配置校验器端口化）。
 *
 * 配置校验器的 `resolve` 是启动期服务：组合根（`runtime.ts` createRuntime）解析配置段一次
 * 并经 `AttestRuntime.contextPolicy` / `.retrievalContextPolicy` 注入，core 只消费注入值，
 * 不再 import `ContextPolicyConfigValidator` / `RetrievalContextConfigValidator`。
 *
 * 直接构造 `AttestRuntime` 的测试夹具/嵌入方缺注入时，按本文件的**确定性出厂口径**兜底——
 * 与 `resolve(undefined)` 的行为逐值一致（出厂 JSON 全 false / 全 off），进程配置不再暗改
 * core 主循环。与 `RuntimeFlags.resolve` 的「确定性空表」同一哲学（阶段4-d-5）。
 *
 * 组合根之外的兜底只在缺注入时发生；要走用户配置请注入解析结果或经 `createRuntime`。
 */

/** 确定性出厂口径快照（组合根缺注入时 core 的唯一兜底真源）。 */
export const ConfigPolicyDefaults = {
  /** 主回合缺省不限步数。子任务上限由委派配置单独决定。 */
  maxSteps: 0,
  /** 工具单次调用的看门狗，直接构造执行器时与启动配置共用。 */
  toolCallTimeoutMs: 600_000,
  /** 外溢预览的字节上限与上下文裁剪的字符阈值一致，避免同一份输出被二次裁剪。 */
  maxToolChars: 24_000,
  /** 上下文工程策略缺省快照（出厂 JSON 全关：阶梯两级 false + 无命中率门限）。 */
  contextPolicy: {
    degradeLadder: { shapersAggressive: false, compactionForce: false },
    cacheGuard: { hitRateFloor: undefined },
  } satisfies ResolvedContextPolicy,
  /** 检索供给策略缺省快照（出厂 JSON：mode off + 出厂上界，全默认 = 检索供给关闭）。 */
  retrievalContext: {
    mode: 'off',
    rewriter: 'off',
    rerank: 'off',
    maxSnippets: 4,
    maxTokens: 600,
  } satisfies RetrievalContextPolicy,
} as const;
