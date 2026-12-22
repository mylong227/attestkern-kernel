import type { RepoMapInjectorFactoryPort } from '../../contracts/ports/context/repoMapInjectorFactoryPort.ts';
import type { RepoMapInjectorOptions } from '../../contracts/ports/context/repoMapInjectorFactoryPort/repoMapInjectorOptions.ts';
import type { RepoMapInjectorPort } from '../../contracts/ports/context/repoMapInjectorPort.ts';
import { RepoMapInjector } from '../context/repoMapInjector.ts';
import { ENV } from '../../contracts/ports/config/envName.ts';
import { repoMapCacheSlice } from '../config/slices/repoMapCacheSlice.ts';
import { log } from '../util/logger.ts';

/**
 * 组合根装配的 repo-map 注入器工厂（阶段4-d-3-c，ADR-007 第 2 类）。
 *
 * owner=Runtime：`Runtime.createRuntime` 与子代理运行时工厂装配；core
 * （AgentStepAssembler）每回合经 `RepoMapInjectorFactoryPort` 调 `create`，
 * 引擎可跨 Runtime 共享，TTL 和嵌入批量快照只属于当前 Runtime。
 */
export class RepoMapInjectorFactory implements RepoMapInjectorFactoryPort {
  public readonly name = 'repo-map-injector-factory';
  private readonly cachePolicy: Readonly<ReturnType<typeof repoMapCacheSlice.parse>>;

  /** 启动时读取一次。非安全项沿用旧 Number 转换和非法值回退，日志不包含原始输入。 */
  public constructor(
    environment: Readonly<NodeJS.ProcessEnv> = {},
    policy = repoMapCacheSlice.parse(RepoMapInjectorFactory.rawOf(environment)),
  ) {
    this.cachePolicy = Object.freeze(policy);
  }

  public static rawOf(environment: Readonly<NodeJS.ProcessEnv>) {
    const raw = environment[ENV.repoMapTtlMs];
    const batch = Math.floor(Number(environment[ENV.embedBatch]));
    const validBatch = Number.isSafeInteger(batch) && batch > 0;
    if (environment[ENV.embedBatch] !== undefined && !validBatch) {
      log.warn('context.embedBatch.invalid', { key: ENV.embedBatch, from: 'env', source: 'default' });
    }
    const ttl = raw === undefined ? undefined : Number(raw);
    const invalid = ttl !== undefined && (!Number.isFinite(ttl) || ttl < 0);
    if (invalid) {
      log.warn('context.repoMapTtl.invalid', { key: ENV.repoMapTtlMs, from: 'env', source: 'default' });
    }
    return {
      ...(validBatch ? { embedBatch: batch } : {}),
      ...(ttl === undefined || invalid ? {} : { repoMapTtlMs: ttl }),
    };
  }

  /**
   * 构造一次 repo-map 注入器。
   * @param options 注入器装配项（工作区根/启用位/引擎/嵌入/降档信号）。
   * @returns repo-map 注入器端口实例。
   */
  public create(options: RepoMapInjectorOptions): RepoMapInjectorPort {
    return new RepoMapInjector(options, this.cachePolicy);
  }
}
