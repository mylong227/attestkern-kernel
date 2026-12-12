import type { PluginTrustEntry } from "./pluginTrustEntry.ts";

/** 信任记录文件形状（用户级 `<AttestHome>/plugin-trust.json`）。 */
export interface PluginTrustFile {
  /** 记录格式版本（未知版本一律按不可信处理）。 */
  readonly version: 1;
  /** 插件名 → 安装记录（键 = 安装目录名）。 */
  readonly plugins: Readonly<Record<string, PluginTrustEntry>>;
}
