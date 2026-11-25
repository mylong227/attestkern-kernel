
/**
 * 锚定验证状态（单条回执内所有 anchor 的聚合口径）。
 *
 * - `none`：没有锚（合规档必填，见 `NOT_ANCHORED`）；
 * - `verified`：**imprint 匹配且 CMS 签名在给定信任输入下验证通过**——`anchored` 的唯一来源；
 * - `unsupported` / `malformed` / `imprint-mismatch` / `signature-invalid` / `untrusted`：
 *   fail-closed 的未证明状态，各自对应一个 `ANCHOR_*` 问题码。
 */
export type AnchorVerificationStatus =
  | 'none'
  | 'verified'
  | 'unsupported'
  | 'malformed'
  | 'imprint-mismatch'
  | 'signature-invalid'
  | 'untrusted';
