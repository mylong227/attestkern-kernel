import type { IsolationAxis } from './isolationAxis.ts';

/** 由可信执行后端提供的已核实能力。换根和撤权后必须换证或撤回。 */
export interface IsolationEvidence {
  readonly workspaceRoot: string;
  readonly backend: string;
  readonly policyVersion: string;
  readonly expiresAtMs: number;
  readonly platform: NodeJS.Platform;
  readonly axes: Readonly<Partial<Record<IsolationAxis, 'proven' | 'absent' | 'unknown'>>>;
}
