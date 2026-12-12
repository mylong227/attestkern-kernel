import type { PluginTrustEntry } from "./pluginTrustEntry.ts";
import type { PluginTrustProblemCode } from "./pluginTrustProblemCode.ts";

/** 信任记录文件读取结果（缺文件 = 空表；损坏 = 空表 + 问题码）。 */
export interface TrustLoadResult {
  /** 插件名 → 安装记录。 */
  readonly entries: Readonly<Record<string, PluginTrustEntry>>;
  /** 整份记录不可用时的原因码（此时 entries 为空表）。 */
  readonly problem?: PluginTrustProblemCode | undefined;
  /** 人读明细（日志用）。 */
  readonly detail?: string | undefined;
}
