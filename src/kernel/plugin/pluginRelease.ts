import type { PluginUpgradePreview } from '../../contracts/ports/plugin/pluginUpgradePreview.ts';

/** 宿主批准的不可变安装身份，每次切换有独立的代次。 */
export type PluginRelease = PluginUpgradePreview['current'] & {
  readonly id: string;
  readonly source: 'bundled' | 'local' | 'remote';
  readonly approvalDigest: string;
  readonly policyDigest: string;
};
