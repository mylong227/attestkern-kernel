
/** 审计包导出结果（可交给第三方离线复核的三件套）。 */
export interface AttestKernelReceiptBundle {
  readonly directory: string;
  readonly packPath: string;
  readonly trustPath: string;
  /** 未签名链没有摘要文件（不伪造「可信摘要」）。 */
  readonly summaryPath?: string | undefined;
}
