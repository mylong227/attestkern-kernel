import type { PluginDescriptor } from '../manifest/pluginDescriptor.ts';

/**
 * 宿主侧一条插件信任记录（安装时写入，装载时比对）。
 *
 * `source` 是**安装器判定**的来源，不是磁盘清单自述值——这正是本记录存在的理由：
 * 工作区内的 `attestkern.plugin.json` 可被模型写盘改写，不能作为隔离档的判据。
 */
export interface PluginTrustEntry {
  /** 安装器判定的来源。 */
  readonly source: PluginDescriptor['source'];
  /** 安装时写盘的清单正文 SHA-256（十六进制）。 */
  readonly manifestDigest: string;
  /** 安装时间（ISO）。 */
  readonly installedAt: string;
  /** 安装器写入的受管代次。旧版清单记录不包含此字段。 */
  readonly releaseId?: string | undefined;
}
