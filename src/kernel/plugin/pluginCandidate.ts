import type { PluginManifest } from './manifest.ts';
import type { PluginRelease } from './pluginRelease.ts';

/** 安装与升级共用的已准备制品，不包含可执行插件对象。 */
export interface PluginCandidate {
  readonly files: Map<string, Buffer>;
  readonly manifest: PluginManifest;
  readonly identity: Omit<PluginRelease, 'id' | 'approvalDigest' | 'policyDigest'>;
}
