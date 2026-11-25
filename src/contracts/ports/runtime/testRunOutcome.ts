/** Bounded output from a verification command that actually ran. */
export interface TestRunOutcome {
  readonly exitCode: number | null;
  readonly output: string;
  readonly timedOut: boolean;
  readonly truncated?: boolean | undefined;
}
