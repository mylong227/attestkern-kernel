import type { RepoMapInjectorFactoryPort } from '../../contracts/ports/context/repoMapInjectorFactoryPort.ts';
import type { RepoMapInjectorOptions } from '../../contracts/ports/context/repoMapInjectorFactoryPort/repoMapInjectorOptions.ts';
import type { RepoMapInjectorPort } from '../../contracts/ports/context/repoMapInjectorPort.ts';
import { RepoMapInjector } from '../context/repoMapInjector.ts';

/**
 * 组合根装配的 repo-map 注入器工厂（阶段4-d-3-c，ADR-007 第 2 类）。
 *
 * owner=Runtime：`Runtime.createRuntime` 与子代理运行时工厂装配；core
 * （AgentStepAssembler）每回合经 `RepoMapInjectorFactoryPort` 调 `create`，
 * 不再现场 `new RepoMapInjector`。工厂无状态（引擎/嵌入随选项传入）。
 */
export class RepoMapInjectorFactory implements RepoMapInjectorFactoryPort {
  public readonly name = 'repo-map-injector-factory';

  /**
   * 构造一次 repo-map 注入器。
   * @param options 注入器装配项（工作区根/启用位/引擎/嵌入/降档信号）。
   * @returns repo-map 注入器端口实例。
   */
  public create(options: RepoMapInjectorOptions): RepoMapInjectorPort {
    return new RepoMapInjector(options);
  }
}
