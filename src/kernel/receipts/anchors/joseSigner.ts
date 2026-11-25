/**
 * Ed25519（EdDSA）回执签名器——基于 `jose`（仓库既有生产依赖）。
 *
 * 覆盖对象 = payload 的 JCS 规范化字节；签名以 JWS Flattened 形态承载，
 * 这里只取其中的 signature 分量（信封契约 `ReceiptSignature` 的 value）。
 */
export { JoseReceiptSigner } from "./joseSigner/joseReceiptSigner.ts";
export type { JoseReceiptSignerOptions } from "./joseSigner/joseReceiptSignerOptions.ts";
