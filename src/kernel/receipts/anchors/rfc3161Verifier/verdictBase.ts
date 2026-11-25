
/** 已解析的令牌事实（各阶段共享，不含最终 status/flags）。 */
export interface VerdictBase {
  readonly statusName: string;
  readonly genTime: string;
  readonly hashAlgorithmOid: string;
  readonly nonce: string | undefined;
  readonly nonceChecked: boolean;
  readonly nonceMatched: boolean;
  readonly genTimeAgeMs: number;
  readonly genTimePrecisionMs: number;
}
