import type { IsolationAxis } from '../runtime/sandbox/isolationAxis.ts';

/** 宿主提供的执行底线。来源未确认时四项全部必需。 */
export interface MinimumIsolation {
  readonly trust: 'trusted' | 'untrusted' | 'unknown';
  readonly policyVersion: string;
  readonly required: readonly IsolationAxis[];
}
