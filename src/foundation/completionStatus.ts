export interface CompletionStatus {
  readonly interrupted?: boolean | undefined;
  readonly persisted?: boolean | undefined;
  readonly truncated?: boolean | undefined;
  readonly aborted?: boolean | undefined;
  readonly pendingRequests?: readonly object[] | undefined;
  readonly verification?: {
    readonly state: string;
    readonly reason: string;
    readonly revision?: string;
  } | undefined;
  readonly review?: {
    readonly required: boolean;
    readonly coverage: string;
    readonly blocking?: number;
    readonly revision?: string;
  } | undefined;
  readonly verificationState?: string | undefined;
}
