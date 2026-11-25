import type { ProviderPresetConfig } from "../../../contracts/ports/config/providerPresetConfig.ts";

/** 快捷串解析的中间结果（厂商预设 + 生效模型名）。 */
export interface ShortcutTarget {
  readonly preset: ProviderPresetConfig;
  readonly modelId: string;
}
