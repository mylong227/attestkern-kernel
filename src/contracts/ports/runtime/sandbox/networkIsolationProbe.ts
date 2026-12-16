/**
 * 一次真实 canary 探测的结构化结果。
 *
 * 只有 `passed: true` 且 `evidence` 非空且 `error` 为空才可能升级为 hard-block；
 * 缺任一项均为 fail-closed（不伪造 OS 级强制阻断）。
 */
export interface NetworkIsolationProbe {
  /** 原生 socket 是否确实被阻断（未走代理变量）。 */
  readonly passed: boolean;
  /** 证据串（如被拒的 errno / 抓包摘要），非空才可审计。 */
  readonly evidence: string;
  /** 探测异常说明；非空即视为失败，不接受升级。 */
  readonly error?: string | undefined;
  /** 探测完成的 ISO 时间串（用于判定新鲜度）。 */
  readonly probedAt: string;
  /** 后端给出的依据说明。 */
  readonly basis: string;
}
