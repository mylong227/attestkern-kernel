import type { AgentResult } from '../agent/agentResult.ts';
import type { VerificationSummary } from './verificationSummary.ts';

/** 父级集成的独立结果。只有存档成功且同版验收通过才允许交付。 */
export interface IntegrationReport {
  readonly id: string;
  readonly tasks: readonly string[];
  readonly state: 'not-applied' | 'pending' | 'failed' | 'confirmed';
  readonly applied: boolean;
  readonly deliverable: boolean;
  readonly persisted: boolean;
  readonly paths: readonly string[];
  readonly conflicts?: readonly string[];
  readonly reason: string;
  readonly baseline: string;
  readonly patchId: string;
  readonly revision?: string;
  readonly recovery: readonly string[];
  readonly verification?: VerificationSummary;
  readonly review?: AgentResult['review'];
}
