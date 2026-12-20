import type { RetrievalContextPort } from '../../contracts/ports/context/retrievalContextPort.ts';
import type { RetrievalContextSupplyFactoryPort } from '../../contracts/ports/context/retrievalContextSupplyFactoryPort.ts';
import type { RetrievalContextSupplyOptions } from '../../contracts/ports/context/retrievalContextSupplyFactoryPort/retrievalContextSupplyOptions.ts';
import type { ModelPort } from '../../contracts/ports/model/model.ts';
import { ModelQueryRewriter } from '../context/modelQueryRewriter.ts';
import { ModelReranker } from '../context/modelReranker.ts';
import { RetrievalContextSupply } from '../context/retrievalContextSupply.ts';

/**
 * 组合根装配的检索供给工厂（阶段4-d-3，ADR-007 第 2 类）。
 *
 * owner=Runtime：`Runtime.createRuntime` 捕获模型端口构造一次；core（agentStepAssembler）
 * 每回合经 `RetrievalContextSupplyFactoryPort` 调 `create`，不再现场 `new` 实现类。
 * 查询改写器（M66）/精排器（M67）按策略档位在此接入——`model` 档才构造，
 * off 缺省零行为（与迁移前逐字一致）。
 */
export class RetrievalContextSupplyFactory implements RetrievalContextSupplyFactoryPort {
  public readonly name = 'retrieval-context-supply-factory';

  /**
   * @param model 运行时模型端口（改写/精排实现消费；与 `memory_search` 同源）。
   */
  public constructor(private readonly model: ModelPort) {}

  /**
   * 构造一次检索供给（无状态工厂，可重复调用）。
   * @param options 供给装配项（core 按回合提供策略/估算/降档/阈值/审计出口）。
   * @returns 检索供给端口实例。
   */
  public create(options: RetrievalContextSupplyOptions): RetrievalContextPort {
    return new RetrievalContextSupply({
      ...options,
      // M66 查询改写：rewriter=model 才接（off 缺省零行为）。
      ...(options.policy.rewriter === 'model' ? { rewriter: new ModelQueryRewriter(this.model) } : {}),
      // M67 检索精排：rerank=model 才接（off 缺省零行为；降档时供给侧跳过）。
      ...(options.policy.rerank === 'model' ? { reranker: new ModelReranker(this.model) } : {}),
    });
  }
}
