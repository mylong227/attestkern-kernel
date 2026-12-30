/** 已向原执行器核实的非成功终态。对账绝不能签发通过结论。 */
export interface VerificationReconciliation {
  readonly run: number;
  readonly attemptId: string;
  readonly targetId: string;
  readonly disposition: 'not-dispatched' | 'confirmed-failed' | 'ended-unverified';
  readonly actor?: string;
}
