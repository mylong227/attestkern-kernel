import type { AttestConfig } from '../../contracts/ports/config/attestConfig.ts';
import type { CostBudgetConfig } from '../config/slices/costBudgetConfig.ts';
import type { ModelAccessConfig } from '../config/slices/modelAccessConfig.ts';
import { CostBudgetProjection } from '../config/slices/costBudgetProjection.ts';
import { ModelAccessProjection } from '../config/slices/modelAccessProjection.ts';
import { ConfigComposer } from './configComposer.ts';
import { ModuleComposer } from './moduleComposer.ts';
import { MANIFEST_SLICES, MODULE_MANIFEST } from './moduleManifest.ts';
import { ServiceKeys } from './serviceKeys.ts';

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
    // 阶段3步骤3.1：组合根唯一一处校验静态模块清单（重复/缺失/环/错误 token/未知配置键），
    // fail-closed，早于任何切片解析与端口装配；清单是代码内静态数据，端口取已登记令牌全集。
    new ModuleComposer(MODULE_MANIFEST, Object.values(ServiceKeys), MANIFEST_SLICES).validate();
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
