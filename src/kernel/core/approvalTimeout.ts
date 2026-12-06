/**
 * 审批等待上限（**单一实现**）。
 *
 * 背景（2026-12-05 CR P2）：ToolGate 的主审批有超时，但 CapFlow 确认门与沙箱升级询问
 * 各自直接 `await approvals.decide(...)`——宿主/客户端不返回时整回合永久挂起。
 * 把「超时按 fail-closed 兜底」收成一个实现，两处调用方共用。
 */
export class ApprovalTimeout {
  /** 缺省等待上限：5 分钟（人机交互的合理上界）。 */
  public static readonly DEFAULT_MS = 300_000;

  /**
   * 在等待上限内取审批结论；超时返回 fallback（fail-closed）。
   *
   * @param pending 审批端口的 decide Promise。
   * @param timeoutMs 等待上限（<=0 / 非有限值 ⇒ 不限时，原样等待）。
   * @param fallback 超时/取消时采用的结论。
   * @returns 审批结论或 fallback。
   */
  public static async decision<T>(pending: Promise<T>, timeoutMs: number, fallback: T): Promise<T> {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      return pending;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        pending,
        new Promise<T>((resolve) => {
          timer = setTimeout(() => resolve(fallback), timeoutMs);
        }),
      ]);
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
    }
  }
}
