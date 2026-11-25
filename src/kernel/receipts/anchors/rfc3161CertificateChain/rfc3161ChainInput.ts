
/** 链校验输入（全部来自复核方带外信任材料）。 */
export interface Rfc3161ChainInput {
  /** 叶子证书（TSA 签名证书）PEM。 */
  readonly certificatePem: string;
  /** 中间证书 PEM（顺序不限；构建链时按 issuer/subject 匹配）。 */
  readonly chainPem: readonly string[];
  /** 固定信任根 PEM（必须非空；链必须终止于其中一张）。 */
  readonly trustedRoots: readonly string[];
  /** 允许的 TSA policy OID（可选；给出即强校验 TSTInfo.policy）。 */
  readonly policies?: readonly string[] | undefined;
}
