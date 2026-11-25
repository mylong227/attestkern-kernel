import type { CONFIG_FILE_GROUPS } from '../configFileCodec.ts';

/** 段名。 */
export type ConfigFileGroup = keyof typeof CONFIG_FILE_GROUPS;
