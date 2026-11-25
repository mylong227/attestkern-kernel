/**
 * 资产实例（ADR-0009 · EVOLVIX_SPEC §1.2）：本体 + 溯源 + 适应度 + 治理状态。
 *
 * 设计取向：`asset` 保持 `unknown`——**由所属 `CapabilitySchema.validate` 把关**，注册表不猜结构。
 * 这样接入新类型不需要改本文件（上限轴 1），也不会出现「注册表里塞了半个类型的字段」。
 *
 * 三个附加面的用途：
 * - `lineage`：溯源，可渲染为「进化系谱」（谁生了它、用哪个算子、什么时候）；
 * - `fitness`：最近一次评估（评估器写入，**只增不改**），`ledgerSeq` 之外的第二个可审计锚点；
 * - `governance`：信任档 / 隔离档 / 状态 / 最近一次状态变化的台账序号——**任何变更必须留台账**
 *   （波次的「无台账不生效」纪律）。
 */
import type { CapabilityLineage } from "./capabilityRecord/capabilityLineage.ts";
export type { CapabilityFitness } from "./capabilityRecord/capabilityFitness.ts";
export type { CapabilityGovernance } from "./capabilityRecord/capabilityGovernance.ts";
export type { CapabilityLineage } from "./capabilityRecord/capabilityLineage.ts";

import type { CapabilityFitness } from "./capabilityRecord/capabilityFitness.ts";

import type { CapabilityGovernance } from "./capabilityRecord/capabilityGovernance.ts";

/** 资产实例。 */
export interface CapabilityRecord {
  /** 资产本体（由所属 Schema.validate 把关）。 */
  readonly asset: unknown;
  /** 所属类型键（必须是已注册的 `CapabilitySchema.kind`）。 */
  readonly schemaKind: string;
  /** 溯源。 */
  readonly lineage: CapabilityLineage;
  /** 最近一次评估（未评估为 undefined）。 */
  readonly fitness: CapabilityFitness | undefined;
  /** 治理状态。 */
  readonly governance: CapabilityGovernance;
}
