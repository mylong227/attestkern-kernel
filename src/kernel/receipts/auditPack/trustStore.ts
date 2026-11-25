
/** 信任根：kid → 公钥材料（SPKI PEM 或 KeyObject）。复核方自带，签发方无权指定。 */
export type TrustStore = Readonly<Record<string, string | Uint8Array>>;
