
/** TSTInfo 中验证所需的字段。 */
export interface ParsedTstInfo {
  readonly policyOid: string;
  readonly hashAlgorithmOid: string;
  readonly hashedMessage: Buffer;
  readonly genTime: string;
  /** TSTInfo.nonce（规范化十六进制；未携带时 undefined）。 */
  readonly nonce?: string | undefined;
  /** genTime 声明精度（毫秒：整秒 1000 / 毫秒 1）。 */
  readonly genTimePrecisionMs: number;
}
