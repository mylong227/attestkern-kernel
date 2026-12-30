/** 外部批准的计划范围。审批返回后、真实创建子进程前，再次核对输入。 */
export interface VerificationDispatch {
  readonly directory: string;
  readonly planId: string;
  assertCurrent(): Promise<void>;
}
