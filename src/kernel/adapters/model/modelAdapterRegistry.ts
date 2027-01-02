import { AttestError, ErrorCode } from '../../../contracts/errors/attestError.ts';
import type { ModelCapabilityKey } from '../../../contracts/ports/model/capability/modelCapabilityKey.ts';
import type { ModelCapabilityRow } from '../../../contracts/ports/model/capability/modelCapabilityRow.ts';
import { MODEL_ENDPOINTS } from '../../../contracts/ports/model/capability/modelEndpoint.ts';
import { MODEL_ADAPTER_IDS } from '../../../contracts/ports/model/modelAdapterId/modelAdapterIds.ts';
import type { ModelPort } from '../../../contracts/ports/model/model.ts';
import { ModelCapabilityGate } from './capability/modelCapabilityGate.ts';
import { ModelCapabilityMatrix } from './capability/modelCapabilityMatrix.ts';
import { MODEL_CAPABILITY_RECORDS } from './capability/modelCapabilityRecords.ts';
import { ModelRequirementAxes } from './capability/modelRequirementAxes.ts';
import { MODEL_ACCESS_ADAPTERS } from './modelAccessContribution.ts';
export { MOCK_ADAPTER_ID } from './modelAccessContribution.ts';
import type { ModelAdapterConfig } from './modelAdapterRegistry/modelAdapterConfig.ts';
import type { ModelAdapterIdentity } from './modelAdapterRegistry/modelAdapterIdentity.ts';
export type { ModelAdapterConfig } from "./modelAdapterRegistry/modelAdapterConfig.ts";
export type { ModelAdapterIdentity } from './modelAdapterRegistry/modelAdapterIdentity.ts';
export type { ModelAdapterSpec } from "./modelAdapterRegistry/modelAdapterSpec.ts";

import type { ModelAdapterSpec } from "./modelAdapterRegistry/modelAdapterSpec.ts";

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
 * 现在**构造只在本文件的表里**：消费方一律经注入的注册表实例 `.get(id)` / `.create(id, …)`，
 * 未知 id 由调用方决定是抛错（路由条目/厂商预设）还是退化为 mock（CLI 兜底）。
 * `create` 是构造的唯一入口：构造出的端口都带能力门禁（EX-01），按矩阵在派发前拒绝已知不支持的必需能力。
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
  private readonly matrix: ModelCapabilityMatrix;

  /**
   * @param specs 表的全部行（构造期校验 id 唯一且非空；重复即抛错，避免「后写的静默覆盖先写的」）。
   * @param matrix 能力矩阵（证据记录）；缺省为随包记录。
   * @throws Error id 为空或重复时抛出
   */
  public constructor(
    specs: readonly ModelAdapterSpec[],
    matrix: ModelCapabilityMatrix = new ModelCapabilityMatrix(MODEL_CAPABILITY_RECORDS),
  ) {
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
    this.matrix = matrix;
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
   * 构造适配器并套上能力门禁（唯一允许 `new` 各模型适配器的位置）。
   * @param type 适配器标识（未登记即抛 CONFIG_ERROR）。
   * @param config 端点 / 模型 / Key。
   * @param identity 提供商与部署方声明（进入矩阵标识与 `declared` 格）。
   * @returns 带能力门禁的模型端口；其 `row` 即该模型的矩阵行。
   * @throws AttestError 适配器标识未登记。
   */
  public create(type: string, config: ModelAdapterConfig, identity: ModelAdapterIdentity = {}): ModelPort {
    const spec = this.specs.get(type);
    if (spec === undefined) {
      throw new AttestError(ErrorCode.CONFIG_ERROR, `模型适配器注册表未登记 "${type}"`);
    }
    return new ModelCapabilityGate(
      spec.create(config),
      ModelAdapterRegistry.keyOf(type, config.model, identity),
      this.matrix,
      ModelRequirementAxes.fromRoute(identity.capabilities, identity.maxContextTokens),
    );
  }

  /**
   * 某个模型版本的矩阵行（含部署方声明），不构造端口、不触发探测。
   * @param type 适配器标识。
   * @param model 模型版本名。
   * @param identity 提供商与部署方声明。
   * @returns 矩阵行；适配器未登记时全轴 `unknown`。
   */
  public capabilityRow(type: string, model: string, identity: ModelAdapterIdentity = {}): ModelCapabilityRow {
    return ModelCapabilityGate.effective(
      this.matrix.row(ModelAdapterRegistry.keyOf(type, model, identity)),
      ModelRequirementAxes.fromRoute(identity.capabilities, identity.maxContextTokens),
    );
  }

  /** 联合标识：协议由适配器承载，端点类型按内置表取（扩展适配器沿用其名字）。 */
  public static keyOf(type: string, model: string, identity: ModelAdapterIdentity): ModelCapabilityKey {
    const endpoint = MODEL_ENDPOINTS[type as keyof typeof MODEL_ENDPOINTS] ?? type;
    return {
      adapter: type,
      endpoint,
      ...(identity.provider === undefined ? {} : { provider: identity.provider }),
      model,
    };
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
 * @param extra 扩展适配器规格。
 * @param matrix 能力矩阵（证据记录）；缺省为随包记录。
 * @returns 新的注册表实例。
 */
export const createModelAdapterRegistry = (
  extra: readonly ModelAdapterSpec[] = [],
  matrix?: ModelCapabilityMatrix,
): ModelAdapterRegistry =>
  new ModelAdapterRegistry(
    [...MODEL_ADAPTER_IDS.map((id) => ({ id, ...MODEL_ACCESS_ADAPTERS[id] })), ...extra],
    matrix,
  );
