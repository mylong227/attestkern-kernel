import type { AuditSinkLike } from './auditSinkLike.ts';

/** 监督内核选项（全部带默认值，零配置可用）。 */
export interface SupervisorOptions {
  /** 滑动窗口大小（默认 32）：仅最近 N 次执行计入健康分。 */
  readonly windowSize?: number;
  /** 失败率阈值，超过即 degraded（默认 0.25）。 */
  readonly degradeThreshold?: number;
  /** 失败率阈值，超过即 safe（默认 0.5）。 */
  readonly safeThreshold?: number;
  /** 连续失败累计达此值即 locked（默认 5）。 */
  readonly lockAfterConsecutiveFailures?: number;
  /**
   * 失败率判定的**最小样本数**（默认 4）：样本不足时只允许危险工具降 `degraded`，
   * 不做失败率判定。防的是「1 次调用 1 次失败 = 100% 失败率」把正常工具误判成坏工具
   * （2026-10-27 真模型实测：一次失败的 `apply_patch` 就把会话永久推进 safe）。
   */
  readonly minSamples?: number;
  /** 危险工具名（进入 safe/locked 后一律拒绝）。可传数组或集合。 */
  readonly hazardousTools?: ReadonlySet<string> | ReadonlyArray<string>;
  /**
   * 失败样本的**有效期**（毫秒，默认 300000 = 5 分钟，0 = 不过期）。
   *
   * 为什么需要过期：进入 safe/locked 后危险工具被 `intercept` 直接拒绝，被拒调用**不产生
   * 新样本**，窗口会永远停在失败上——没有过期机制时一次长构建超时就能把进程永久锁死
   * `safe/locked`（2026-12-11 CR P1-2 实测：4 次 shell 失败后所有写类工具永久被拒）。
   * 过期后该工具的旧失败不再计入模式判定，下一次调用即成为一次**探测**；探测失败会立刻
   * 刷新样本并重新收紧（fail-closed 方向不变）。
   */
  readonly recoveryCooldownMs?: number;
  /** 判定时钟（默认 `Date.now`；测试注入以获得确定性）。 */
  readonly now?: () => number;
  /** 审计 sink（可选）：模式切换时把健康快照写入哈希链。 */
  readonly audit?: AuditSinkLike;
  /** 会话标识（写入审计 detail 用）。 */
  readonly sessionId?: string;
}
