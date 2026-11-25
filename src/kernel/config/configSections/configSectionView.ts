import type { ResolvedConfig } from "../../../contracts/ports/config/resolvedConfig.ts";
import type { CONFIG_SECTION_KEYS } from '../configSections.ts';
import type { ConfigSection } from "./configSection.ts";

/** 某分区的只读视图类型。 */
export type ConfigSectionView<K extends ConfigSection> = Readonly<
  Pick<ResolvedConfig, (typeof CONFIG_SECTION_KEYS)[K][number]>
>;
