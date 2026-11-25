
/** 六分区之一：回执链。 */
export interface ReceiptsHealthDetail extends Record<string, unknown> {
  readonly issuerId: string;
  /** 链条数。 */
  readonly count: number;
  readonly signed: boolean;
  readonly anchored: boolean;
  readonly persisted: boolean;
}
