import type { PluginManifest } from './pluginManifest.ts';

/** 宿主展示的升级差异。摘要只确认字节一致性，不代表发布者对制品签名。 */
export interface PluginUpgradePreview {
  readonly name: string;
  readonly digest: string;
  readonly hostVersion: string;
  readonly apiVersion: string;
  readonly policyDigest: string;
  readonly current: {
    readonly version: string;
    readonly source: PluginManifest['source'];
    readonly entry: string;
    readonly artifact: string;
    readonly permissions: readonly string[];
    readonly dataVersion: string;
    readonly signature: 'verified' | 'unsigned';
  };
  readonly candidate: PluginUpgradePreview['current'];
  readonly compatibility: 'legacy' | 'compatible' | 'incompatible';
  readonly permissions: {
    readonly added: readonly string[];
    readonly removed: readonly string[];
    readonly retained: readonly string[];
    readonly unknown: readonly string[];
    readonly denied: readonly string[];
  };
  readonly runtime: {
    readonly backend: 'host' | 'worker';
    readonly remoteAllowed: boolean;
    readonly requiresRestart: boolean;
    readonly tools: readonly string[];
    readonly rpc: readonly string[];
    readonly conflicts: readonly string[];
    readonly inFlight: number;
    readonly contributions: PluginManifest['contributions'];
  };
  readonly data: {
    readonly scope: 'plugin-store';
    readonly snapshot: string;
    readonly recovery: 'unchanged' | 'reversible' | 'backup' | 'unsupported';
  };
}
