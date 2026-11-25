import type { IsolationLevel } from "../../capability/isolationLevel.ts";
import type { TrustTier } from "../../capability/trustTier.ts";

/** 资产包内的一条资产（本体 + 可选治理请求）。 */
export interface PackAssetEntry {
  /** 所属类型键（必须是安装方已注册的类型）。 */
  readonly schemaKind: string;
  /** 资产名（包内唯一；与既有资产重名即拒装）。 */
  readonly name: string;
  /** 资产本体（由所属类型 `validate` 把关）。 */
  readonly asset: unknown;
  /** 溯源：来源资产名 / 父候选。 */
  readonly parents?: readonly string[] | undefined;
  /** 溯源：产生它的算子（缺省由安装流水线写 `pack:install`）。 */
  readonly operator?: string | undefined;
  /** 治理**请求**（只可收紧；越权请求 ⇒ 整包拒，不静默取交集）。 */
  readonly governance?:
    | {
        /** 请求信任档。 */
        readonly trustTier?: TrustTier | undefined;
        /** 请求隔离档。 */
        readonly isolation?: IsolationLevel | undefined;
      }
    | undefined;
}
