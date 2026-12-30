import type { AgentResult } from '../agent/agentResult.ts';
import type { VerificationRequest } from './verificationRequest.ts';

/** 仅受信宿主提交。任务按依赖顺序列出，补丁从已保存的子任务读取。 */
export interface IntegrationRequest {
  readonly tasks: readonly { readonly taskId: string; readonly dependsOn?: readonly string[] }[];
  readonly additionalPaths?: readonly string[];
  readonly environment?: VerificationRequest['environment'];
  review(input: {
    readonly paths: readonly string[];
    readonly revision: string;
    readonly coverageId: string;
    readonly patchId: string;
    readonly signal: AbortSignal;
  }): Promise<NonNullable<AgentResult['review']>>;
}
