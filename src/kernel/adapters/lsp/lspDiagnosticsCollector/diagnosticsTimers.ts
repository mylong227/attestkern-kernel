import type { DiagnosticsTimerHandle } from "./diagnosticsTimerHandle.ts";

/**
 * 定时器注入缝（缺省实现直接转发全局 `setTimeout` / `clearTimeout`，**行为逐字不变**）。
 *
 * 为什么留缝：「定时器必须被 `clear()` / 超时路径清理」是本仓铁律，而在缺省实现下
 * 清理动作**不可从外部观察**——清没清都只影响一个拿不到的句柄。注入记录式定时器后，
 * 判据才能区分「真清理了」与「恰好没出事」；注入本身不改变任何默认路径的行为。
 */
export interface DiagnosticsTimers {
  /**
   * 登记到点回调。
   * @param handler 到点回调
   * @param timeoutMs 等待窗口毫秒数
   * @returns 可交给 {@link DiagnosticsTimers.cancel} 的句柄
   */
  readonly schedule: (handler: () => void, timeoutMs: number) => DiagnosticsTimerHandle;
  /**
   * 清理句柄。
   * @param handle {@link DiagnosticsTimers.schedule} 返回的句柄
   */
  readonly cancel: (handle: DiagnosticsTimerHandle) => void;
}
