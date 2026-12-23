import { MODEL_ADAPTER_IDS } from '../../../contracts/ports/model/modelAdapterId/modelAdapterIds.ts';
import { MODEL_ACCESS_ADAPTERS } from './modelAccessContribution.ts';
export { MOCK_ADAPTER_ID } from './modelAccessContribution.ts';
export type { ModelAdapterConfig } from "./modelAdapterRegistry/modelAdapterConfig.ts";
export type { ModelAdapterSpec } from "./modelAdapterRegistry/modelAdapterSpec.ts";

import type { ModelAdapterSpec } from "./modelAdapterRegistry/modelAdapterSpec.ts";
import { ErrorCode, AttestError } from '../../../contracts/errors/attestError.ts';

/**
 * 模型适配器注册表（**适配器名 → 构造器的一张表**）。
 *
 * ## 为什么（审计 §3.4「扩展接缝是改一处漏一处」的收口；用户指令）
 *
 * 此前「适配器名 → 具体类」的分支在**三个地方各写一遍**：
 * `cli/cliBuildConfig.buildModel`（4 分支）、`config/configBuilder.buildRouterAdapter`（3 分支）、
 * `server/services/providerProbe.buildModelForProvider`（2 分支）——加一个适配器要同时改三处，
 * 而三处的兜底与报错口径还会各自漂移（同一组端点地址也曾在两处各写一遍，见 `defaults/endpoints.json`）。
 *
 * 现在**构造只在本文件的表里**：消费方一律经注入的注册表实例 `.get(id)`，未知 id 由调用方决定
 * 是抛错（路由条目/厂商预设）还是退化为 mock（CLI 兜底）。
 *
 * ## 表与其它两处声明的分工（避免第三次漂移）
 *
 * - `cli/cliEnums.MODEL_ADAPTERS`：CLI 解析期的**枚举白名单**（`satisfies CliArgs['modelAdapter'][]`
 *   提供编译期防漂移），本表不再重复该职责；
 * - `config/configError.ENUM_VALUES.modelAdapter`：配置文件校验白名单。
 * - 三者的一致性由 `tests/unit/adapterFactories.test.ts` 机械核对（曾实测 `llamacpp` 只在
 *   `FileConfig` 类型与 CLI 枚举里、**漏在配置校验白名单**中 ⇒ 配置文件写 `llamacpp` 被判非法）。
 *
 * 兜底值（端点 / 模型 / 凭据 env 名）**不在本表**，而在 `defaults/endpoints.json`（改数据不改代码）。
 */
export class ModelAdapterRegistry {
  /** 适配器标识 → 规格。 */
  private readonly specs: ReadonlyMap<string, ModelAdapterSpec>;

  /**
   * @param specs 表的全部行（构造期校验 id 唯一且非空；重复即抛错，避免「后写的静默覆盖先写的」）。
   * @throws Error id 为空或重复时抛出
   */
  public constructor(specs: readonly ModelAdapterSpec[]) {
    const map = new Map<string, ModelAdapterSpec>();
    for (const spec of specs) {
      if (typeof spec?.id !== 'string' || spec.id.trim() === '') {
        throw new AttestError(ErrorCode.CONFIG_ERROR, `模型适配器注册表存在空 id`);
      }
      if (map.has(spec.id)) {
        throw new AttestError(ErrorCode.CONFIG_ERROR, `模型适配器注册表存在重复 id：${String(spec.id)}`);
      }
      if (typeof spec.create !== 'function') {
        throw new AttestError(ErrorCode.CONFIG_ERROR, `模型适配器缺少构造器：${spec.id}`);
      }
      map.set(spec.id, Object.freeze({ ...spec, id: spec.id, create: spec.create }));
    }
    this.specs = map;
  }

  /**
   * 按适配器标识取规格。
   * @param id 适配器标识。
   * @returns 规格；未登记返回 undefined（由调用方决定抛错还是兜底）。
   */
  public get(id: string): ModelAdapterSpec | undefined {
    return this.specs.get(id);
  }

  /**
   * 全部已登记适配器标识（按登记顺序）。
   * @returns 标识列表。
   */
  public ids(): readonly string[] {
    return [...this.specs.keys()];
  }
}

/**
 * 建一张注册表（阶段3步骤3.3-b）：默认表体来自 `model-access` 模块的贡献清单，
 * `extra` 用于扩展演练/测试 codec（一行注册，不改 core / ConfigFactory 默认表）。
 *
 * 顺序即清单顺序（`--help` 与枚举提示的展示顺序）。不再导出全局共享实例——
 * 组合根/装配点显式创建并注入；每次调用返回独立表。
 */
export const createModelAdapterRegistry = (
  extra: readonly ModelAdapterSpec[] = [],
): ModelAdapterRegistry =>
  new ModelAdapterRegistry([
    ...MODEL_ADAPTER_IDS.map((id) => ({ id, ...MODEL_ACCESS_ADAPTERS[id] })),
    ...extra,
  ]);
