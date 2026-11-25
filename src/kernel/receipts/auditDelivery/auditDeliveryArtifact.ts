import type { AuditDeliveryManifest } from "./auditDeliveryManifest.ts";

/** 编码产物：manifest + 分片内容（调用方落盘 / 传输）。 */
export interface AuditDeliveryArtifact {
  readonly manifest: AuditDeliveryManifest;
  readonly parts: readonly { readonly name: string; readonly bytes: Uint8Array }[];
}
