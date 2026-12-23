export interface CompletionStatus {
  readonly interrupted?: boolean | undefined;
  readonly persisted?: boolean | undefined;
  readonly truncated?: boolean | undefined;
  readonly aborted?: boolean | undefined;
  readonly verificationState?: string | undefined;
}
