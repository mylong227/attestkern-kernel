
/**
 * 内核哨兵健康报告契约（M55）：嵌入者一次 `kernel.diagnostics()` 拿到的机读结论。
 *
 * 两条纪律：
 *  1. **absent ≠ degraded**——能力未配置是 `absent`（如实，非病）；探测到的异常才是
 *     `degraded`（病，必带机读问题码）；
 *  2. **fail-soft 不静默**——哨兵自身的子探测抛错 ⇒ 该分区 `degraded` +
 *     `SENTINEL_SECTION_FAILED`（诊断器绝不能成为第二个故障源，但也绝不吞错）。
 */

/** 单分区健康状态。 */
export type KernelHealthStatus = 'ok' | 'degraded' | 'absent';
