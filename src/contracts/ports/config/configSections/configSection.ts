import type { CONFIG_SECTION_KEYS } from '../configSections.ts';

/** 分区名。 */
export type ConfigSection = keyof typeof CONFIG_SECTION_KEYS;
