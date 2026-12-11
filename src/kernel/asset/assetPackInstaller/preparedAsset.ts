import type { PackAssetEntry } from '../../../contracts/ports/asset/assetPack/packAssetEntry.ts';
import { type IsolationLevel } from "../../../contracts/ports/capability/isolationLevel.ts";
import { type TrustTier } from "../../../contracts/ports/capability/trustTier.ts";

/** 预检通过的待装条目（含算好的档位）。 */
export interface PreparedAsset {
  /** 包内条目。 */
  readonly entry: PackAssetEntry;
  /** 生效信任档（已收紧）。 */
  readonly trustTier: TrustTier;
  /** 生效隔离档（已收紧）。 */
  readonly isolation: IsolationLevel;
}
