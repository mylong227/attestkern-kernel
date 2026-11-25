
/**
 * 工具级资源域闸端口（2026-10-28，BLOCKERS §5：给工具声明资源域与锁语义）。
 *
 * 解决的真实争抢：`BrowserSession` 跨调用复用同一浏览器——两个会话并发调
 * `browser_act` / `browser_screenshot` 会互踩同一标签页（A navigate 与 B screenshot
 * 交错 ⇒ B 截到 A 的页面）。技能激活层的 `exclusive` 只管同会话同回合的规划，
 * 跨**会话**的工具级争抢由本闸管。实现见 `core/toolResourceGate.ts`；
 * 声明表（工具 → 域）见 `ports/tool/toolResourceDomains.ts`（单一来源）。
 */

/** 资源域闸观测快照。 */
export interface ToolResourceGateStats {
  /** 有状态的域数量。 */
  readonly keys: number;
  /** 正在持有的读锁总数。 */
  readonly readers: number;
  /** 正在持有的写锁总数（每域 0/1，跨域求和）。 */
  readonly writers: number;
  /** 排队等待者总数。 */
  readonly waiters: number;
}
