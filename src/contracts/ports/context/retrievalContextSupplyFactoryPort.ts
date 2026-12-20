import type { RetrievalContextPort } from './retrievalContextPort.ts';
export type { RetrievalContextSupplyOptions } from './retrievalContextSupplyFactoryPort/retrievalContextSupplyOptions.ts';
export type { RetrievalSupplyReport } from './retrievalContextSupplyFactoryPort/retrievalSupplyReport.ts';

import type { RetrievalContextSupplyOptions } from './retrievalContextSupplyFactoryPort/retrievalContextSupplyOptions.ts';

/**
 * 检索供给工厂端口（阶段4-d-3，ADR-007 第 2 类）。
 *
 * 检索供给的装配依赖运行时模型端口（查询改写/精排实现）且每回合随会话记录器/压缩器
 * 变化——本质是组合根级装配，却曾放在 core 现场 `new`。迁移后组合根装配本工厂
 * （捕获模型端口），core 每回合经端口调 `create`，不再 import 具体实现类。
 *
 * 实现纪律：工厂必须无状态（create 可重复调用）；core 侧在供给启用而工厂缺席时
 * fail-closed 抛 `NOT_CONFIGURED`（与审计工厂同课：配置了能力却不接线 = 启动期暴露）。
 */
export interface RetrievalContextSupplyFactoryPort {
  /** 端口名（诊断呈现用）。 */
  readonly name: string;
  /**
   * 构造一次检索供给。
   * @param options 供给装配项（策略/估算访问器/降档信号/阈值/审计出口由 core 按回合提供；
   *   查询改写器与精排器由工厂按策略档位接入，调用方不得自带实现实例）。
   * @returns 检索供给端口实例。
   */
  create(options: RetrievalContextSupplyOptions): RetrievalContextPort;
}
