import type { SessionEvent } from '../runtime/event/sessionEvent.ts';

/**
 * repo-map 注入器端口（阶段4-d-3-c，ADR-007 第 2 类）。
 *
 * 注入器从事件流推导任务文本、按任务形状闸决定是否构建，并处理混合检索/降档——
 * 本质是 core 每回合消费的编排协作者，却曾由 `StepContextBuilder` 现场 `new` 具体实现。
 * 迁移后组合根装配工厂，core 只认本端口。
 *
 * 实现纪律：全部外部读取失败 fail-closed（返回 null 跳过该片段），绝不因上下文增强
 * 阻断主流程（与迁移前一致）。
 */
export interface RepoMapInjectorPort {
  /** 端口名（诊断呈现用）。 */
  readonly name: string;
  /**
   * 构建本轮 repo-map 上下文。
   * @param events 会话事件流（推导查询文本）。
   * @param query 预派生查询（可选）：调用方已用共享派生器算过时直传（单遍合并，M60 批次收口）；
   *   缺省由实现从 events 派生（口径不变）。
   * @returns repo-map 文本；未启用/无查询/任务形状不匹配/失败时为 null。
   */
  build(events: readonly SessionEvent[], query?: string): Promise<string | null>;
}
