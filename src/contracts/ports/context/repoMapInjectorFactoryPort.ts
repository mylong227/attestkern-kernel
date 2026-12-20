import type { RepoMapInjectorOptions } from './repoMapInjectorFactoryPort/repoMapInjectorOptions.ts';
import type { RepoMapInjectorPort } from './repoMapInjectorPort.ts';
export type { RepoMapInjectorOptions } from './repoMapInjectorFactoryPort/repoMapInjectorOptions.ts';

/**
 * repo-map 注入器工厂端口（阶段4-d-3-c，ADR-007 第 2 类）。
 *
 * 组合根装配本工厂；`AgentStepAssembler` 每回合经端口构造注入器并随 deps 下发，
 * core 不再现场 `new RepoMapInjector`（context 实现类）。
 */
export interface RepoMapInjectorFactoryPort {
  /** 端口名（诊断呈现用）。 */
  readonly name: string;
  /**
   * 构造一次 repo-map 注入器（工厂无状态，可重复调用）。
   * @param options 注入器装配项（工作区根/启用位/引擎/嵌入/降档信号）。
   * @returns repo-map 注入器端口实例。
   */
  create(options: RepoMapInjectorOptions): RepoMapInjectorPort;
}
