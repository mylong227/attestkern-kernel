import type { PluginRelease } from './pluginRelease.ts';

/** 只使用相对操作标识，禁止从日志读取任意文件路径。 */
export interface PluginUpgradeJournal {
  readonly name: string;
  readonly previous: PluginRelease;
  readonly next: PluginRelease;
  readonly dataSnapshot: string;
  readonly hadData: boolean;
  readonly migratedSnapshot: string;
  readonly stage: 'migration' | 'stopping' | 'directory' | 'trust' | 'activation' | 'committed';
}
