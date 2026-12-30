import type { VerificationRequest } from './verificationRequest.ts';
import type { VerificationReconciliation } from './verificationReconciliation.ts';
import type { VerificationSummary } from './verificationSummary.ts';
import type { SubagentHandoff } from '../../subagent/subagentHandoff.ts';
import type { IntegrationRequest } from './integrationRequest.ts';
import type { IntegrationReport } from './integrationReport.ts';

/** 受信宿主能力。计划声明、每项派发和对账是分开的权限。 */
export interface VerificationHost {
  handoff(sessionId: string, taskId: string): Promise<SubagentHandoff | undefined>;
  integrate(sessionId: string, request: IntegrationRequest, signal?: AbortSignal): Promise<IntegrationReport>;
  /** 分发前由受信宿主提供接收方已验证的最高摘要版本。 */
  forReader(summary: VerificationSummary, version: number | undefined): VerificationSummary;
  inspectWorkspace(signal?: AbortSignal): Promise<
    | { readonly revision: string; readonly scope: 'git-manifest' | 'workspace'; readonly reason: string }
    | { readonly revision: undefined; readonly scope: 'unavailable'; readonly reason: string }
  >;
  execute(sessionId: string, request: VerificationRequest, signal?: AbortSignal): Promise<VerificationSummary>;
  pending(sessionId: string, actor?: string): Promise<readonly {
    readonly run: number;
    readonly attemptId: string | undefined;
    readonly targetId: string;
    readonly turnId: string | undefined;
    readonly remainingRuns: number | undefined;
  }[]>;
  reconcile(sessionId: string, decision: VerificationReconciliation): Promise<void>;
}
