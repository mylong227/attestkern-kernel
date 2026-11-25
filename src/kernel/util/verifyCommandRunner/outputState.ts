
/** 输出累积状态（stdout / stderr 共用一个上限，避免两路各 64KB 撑爆报告）。 */
export interface OutputState {
  readonly chunks: Buffer[];
  bytes: number;
  truncated: boolean;
}
