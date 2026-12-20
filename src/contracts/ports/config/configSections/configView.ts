import type { ConfigSection } from "./configSection.ts";
import type { ConfigSectionView } from "./configSectionView.ts";

/** 全量分区视图（7 个只读分区；构造一次可复用）。 */
export type ConfigView = { readonly [K in ConfigSection]: ConfigSectionView<K> };
