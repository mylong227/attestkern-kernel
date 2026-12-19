import type { AttestConfig } from '../../contracts/ports/config/attestConfig.ts';
import type { CostBudgetConfig } from '../config/slices/costBudgetConfig.ts';
import type { ModelAccessConfig } from '../config/slices/modelAccessConfig.ts';
import { CostBudgetProjection } from '../config/slices/costBudgetProjection.ts';
import { ModelAccessProjection } from '../config/slices/modelAccessProjection.ts';
import { ConfigComposer } from './configComposer.ts';
import { MANIFEST_SLICES } from './moduleManifest.ts';

/**
 * 启动期快照装配（组合根，阶段 1 步骤 4）：调用 {@link ConfigComposer} 把所有已登记切片
 * 按模块分组解析成冻结快照，再把已解析值通过双向投影写回散点配置字段。
 *
 * 这样下游装配器（`configBuilder` / `budgetModelAssembler`）仍消费 legacy projection，
 * 但读到的是 composer 的统一解析结果（同一 schema 幂等重解析），解析 owner 唯一：
 * 任一切片非法即在此 fail-closed，早于任何运行时端口装配。
 * 纯计算（无 I/O、无 env 读取），由 bootstrap 组合根在装配前调用一次。
 */
export class ConfigSnapshotComposer {
  private constructor() {}

  /**
   * 组装快照并写回配置。
   * @param partial 未解析配置（散点字段）。
   * @returns 字段被已解析值覆盖的新配置（不改原对象）。
   * @throws AttestError 任一切片非法（未知键/类型/范围/跨字段冲突）。
   */
  public static apply(partial: AttestConfig): AttestConfig {
    const composer = new ConfigComposer(MANIFEST_SLICES);
    const snapshot = composer.compose({
      modelAccess: ModelAccessProjection.rawOf(partial),
      costBudget: CostBudgetProjection.rawOf(partial),
    });
    return {
      ...partial,
      ...ModelAccessProjection.apply(partial, snapshot.modelAccess as ModelAccessConfig),
      ...CostBudgetProjection.apply(partial, snapshot.costBudget as CostBudgetConfig),
    };
  }
}
