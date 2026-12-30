import type { OrganizationPolicyReference } from '../security/authzen/organizationPolicyReference.ts';
import type { IsolationAxis } from '../runtime/sandbox/isolationAxis.ts';

/** 存入父存储的交接凭据。旧会话缺失此记录表示未知。 */
export interface SubagentHandoff {
  readonly schemaVersion: 1;
  readonly taskId: string;
  readonly parentSessionId: string;
  readonly workspace: {
    readonly id: string;
    readonly kind: 'worktree' | 'copy';
    readonly parentHead?: string;
    readonly parentRevision?: string;
    readonly parentDirty?: boolean;
    readonly childHead?: string;
  };
  readonly policy: OrganizationPolicyReference | { readonly source: 'local' };
  readonly tools: readonly string[];
  readonly expiresAt?: string;
  readonly readOnlyReason?: 'copy' | 'unbound';
  readonly isolation: readonly {
    readonly phase: 'allocated' | 'finished';
    readonly axes: readonly { readonly axis: IsolationAxis; readonly state: 'proven' | 'absent' | 'unknown' }[];
    readonly required?: readonly IsolationAxis[];
    readonly backend?: string;
    readonly platform?: NodeJS.Platform;
    readonly policyVersion?: string;
    readonly expiresAtMs?: number;
  }[];
  readonly budget: {
    readonly owner: string;
    readonly observedAt: string;
    readonly maxSteps: number;
    readonly tokenLimit?: number;
    readonly usageTokens?: number;
    readonly remainingCalls?: number;
    readonly pendingUsd?: number | null;
    readonly remainingUsd?: number;
  };
  readonly changes: {
    readonly state: 'none' | 'complete' | 'truncated' | 'unrecoverable';
    readonly paths: readonly string[];
    readonly digest?: string;
    readonly bytes?: number;
    readonly patchPath?: string;
  };
  readonly outcome: 'completed' | 'cancelled' | 'failed';
  readonly release: 'pending' | 'released' | 'failed';
  readonly persisted: boolean;
}
