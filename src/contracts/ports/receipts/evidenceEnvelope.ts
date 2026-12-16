import type { EvidenceAnchor } from './evidenceAnchor.ts';

/**
 * DSSE/in-toto 证据信封（2026-12 P0-A）。
 *
 * payload 是规范化（JCS）的 Statement JSON 字符串；payloadHash = SHA-256(payload UTF-8)；
 * signature 是签名主体在 agent 信任边界之外对 DSSE PAE(payloadType, payload) 的 Ed25519 签名。
 * 哈希链与透明日志锚是可选增强；离线验证时**缺锚即拒绝**（fail-closed）。
 */
export interface EvidenceEnvelope {
  /** 信封版本（当前 1）。 */
  readonly version: 1;
  /** payload 类型 URI（如 `application/vnd.in-toto+json`）。 */
  readonly payloadType: 'application/vnd.in-toto+json';
  /** 规范化后的 payload 字符串（JCS；验签时原样重算哈希）。 */
  readonly payload: string;
  /** payload 的 SHA-256（hex）。 */
  readonly payloadHash: string;
  /** 签名主体标识（如网关 / 工具提供方 / daemon）。 */
  readonly signerId: string;
  /** 对规范化签署输入的 Ed25519 签名（hex）。 */
  readonly signature: string;
  /** 外部锚（可为空；为空时严格模式拒绝）。 */
  readonly anchors: readonly EvidenceAnchor[];
}
