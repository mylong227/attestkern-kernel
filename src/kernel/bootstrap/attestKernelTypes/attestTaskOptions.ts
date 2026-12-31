import type { AttestConfig } from '../../../contracts/ports/config/attestConfig.ts';
import type { ApprovalRequest } from '../../../contracts/ports/runtime/approval/approvalRequest.ts';
import type { ApprovalDecision } from '../../../contracts/ports/runtime/approval/approvalDecision.ts';
import type { SessionEvent } from '../../../contracts/ports/runtime/event/sessionEvent.ts';
import type { AttestKernelInput } from './attestKernelInput.ts';

/** 任务入口的可选项。只有显式启用的能力才能建立持久存储或监听端口。 */
export interface AttestTaskOptions extends Pick<AttestKernelInput, 'workspaceRoot' | 'maxSteps'> {
  readonly storage?: 'memory' | 'jsonl' | 'sqlite';
  readonly onEvent?: (event: Readonly<{
    source: 'live' | 'transient';
    sessionId: string;
    type: SessionEvent['type'] | 'text_delta' | 'stream_reset';
    seq?: number;
    text?: string;
  }>) => void;
  readonly onApproval?: (request: ApprovalRequest) =>
    ApprovalDecision | 'suspend' | Promise<ApprovalDecision | 'suspend'>;
  readonly policy?: Pick<Partial<AttestConfig>, 'maxSteps' | 'turnTokenBudget' | 'costBudgetUsd' | 'approvalSuspend'> &
    Pick<AttestKernelInput, 'minimumIsolation'> & { readonly requireAudit?: boolean };
  readonly features?: {
    readonly receipts?: boolean | { readonly persist?: boolean; readonly certificates?: boolean };
    readonly longTermMemory?: boolean;
    readonly selfVerify?: AttestConfig['selfVerify'];
    readonly workbench?: boolean;
    readonly mcpServe?: boolean;
  };
  readonly integrations?: Pick<Partial<AttestConfig>, 'model' | 'storage' | 'extraTools' | 'providerPresets' | 'mcpServers'> & {
    readonly authZenPolicy?: Pick<NonNullable<AttestConfig['authZenPolicy']>, 'decisionPort' | 'expectedPolicyHash' | 'organization'>;
    /** 只能由宿主根据已认证的身份设置。多租户必须同时提供独立工作目录。 */
    readonly tenantId?: string;
  };
}
