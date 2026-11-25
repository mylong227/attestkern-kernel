
/** 协议版本探测结果。 */
export interface ProtocolProbe {
  readonly current?: string | undefined;
  readonly supported?: readonly string[] | undefined;
}
