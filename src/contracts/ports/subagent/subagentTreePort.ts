/**
 * 子代理父子树端口（alpha.21，应用侧可注入）。
 *
 * 存在理由：`SubagentOrchestrator` 的父子树此前只在编排器实例内部（内核
 * `configToolRegistry` 里 new），宿主拿不到——编队 UI 只能等 `tool_result` 才知道
 * 子会话 id。把「记录/查询」抽成端口后，宿主可注入自己的实现（或使用内核
 * `SubagentTree`），在子代理**开始运行**时就能拿到 `parentSessionId → childSessionId`
 * 与 `callId → childSessionId` 的映射。
 *
 * 约束：
 * - `link` 由编排器在子代理启动后调用（每对父子/每次调用一次）；
 * - 读取侧只读；实现需自行限界（长时运行进程不能无界增长）。
 */
export interface SubagentTreePort {
  /**
   * 登记一对父子关系（可带触发它的工具调用 id）。
   * @param parentSessionId 父会话 id
   * @param childSessionId 子会话 id
   * @param callId 触发派生的工具调用 id（可选；缺省只记父子）
   * @returns 无返回值
   */
  link(parentSessionId: string, childSessionId: string, callId?: string): void;

  /**
   * 某父会话直接派生的子会话 id（按首次登记顺序）。
   * @param parentSessionId 父会话 id
   * @returns 子会话 id 列表（未知父会话为空数组）
   */
  childrenOf(parentSessionId: string): readonly string[];

  /**
   * 某次工具调用派生的子会话 id。
   * @param callId 工具调用 id
   * @returns 子会话 id；未知调用为 undefined
   */
  childOfCall(callId: string): string | undefined;
}
