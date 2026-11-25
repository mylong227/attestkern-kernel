
/** 溯源（资产从哪来）。 */
export interface CapabilityLineage {
  /** 来源资产名 / 父候选名（空数组 = 原生新建）。 */
  readonly parents: readonly string[];
  /** 产生它的算子（如 `'twist:a+b'` / `'crispr'` / `'pack:install'`）。 */
  readonly operator: string;
  /** 出生时间（ISO 时间戳；由调用方注入，注册表不读墙钟）。 */
  readonly bornAt: string;
}
