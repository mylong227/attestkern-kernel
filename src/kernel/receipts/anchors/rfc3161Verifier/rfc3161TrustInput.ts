import { type Rfc3161ChainInput } from "../rfc3161CertificateChain.ts";

/**
 * TSA 信任输入：由**复核方**带外提供，令牌/签发方无权指定。
 *
 * - `spki`：PEM 公钥（自建 TSA、测试或公钥固定场景）；
 * - `certificate`：PEM 证书（用其 `publicKey` 验签；本复核器不校验证书链/有效期）；
 * - `chain`：叶子证书 + 中间链 + **显式固定的信任根**。该形态会执行完整链校验
 *   （签名链 / genTime 时刻有效期 / TSA EKU / keyUsage / 可选 policy 名单），
 *   详见 {@link Rfc3161CertificateChain}。
 */
export type Rfc3161TrustInput =
  | { readonly kind: 'spki'; readonly publicKeyPem: string }
  | { readonly kind: 'certificate'; readonly certificatePem: string }
  | ({ readonly kind: 'chain' } & Rfc3161ChainInput);
