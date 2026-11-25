import type { IsolationLevel } from "../../capability/isolationLevel.ts";
import type { TrustTier } from "../../capability/trustTier.ts";

/**
 * MCP Registry 字段风格的只读元数据（生态互描述的导出面）。
 *
 * 只导出**公开**信息：类型名/版本/默认档/资产名与档位——不含 instructions 明文等资产内容。
 */
export interface RegistryMetadata {
  /** 类型键。 */
  readonly kind: string;
  /** 契约版本。 */
  readonly version: number;
  /** 该类型默认信任档。 */
  readonly defaultTrustTier: TrustTier;
  /** 该类型默认隔离档。 */
  readonly defaultIsolation: IsolationLevel;
  /** 该类型当前资产摘要（仅公开字段）。 */
  readonly assets: readonly {
    /** 资产名。 */
    readonly name: string;
    /** 当前信任档。 */
    readonly trustTier: TrustTier;
    /** 当前隔离档。 */
    readonly isolation: IsolationLevel;
    /** 生命周期状态。 */
    readonly state: 'active' | 'frozen' | 'revoked';
    /** 溯核算子（`twist:a+b` / `crispr` / `pack:install`）。 */
    readonly operator: string;
  }[];
}
