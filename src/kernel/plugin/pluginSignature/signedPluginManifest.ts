import type { PluginManifest } from "../manifest.ts";

/** 带可选 Ed25519 签名字段插件清单（清单来自外部 JSON，类型上允许额外字段）。 */
export type SignedPluginManifest = PluginManifest & {
  readonly signatureEd25519?: string;
  readonly publisherPublicKey?: string;
};
