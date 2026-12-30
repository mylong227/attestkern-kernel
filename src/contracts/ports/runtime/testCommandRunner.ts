import type { TestRunOutcome } from './testRunOutcome.ts';
import type { VerificationDispatch } from './verificationDispatch.ts';

/** Executes a verification command in the caller's authorization and cancellation context. */
export interface TestCommandRunner {
  run(
    command: string,
    cwd: string,
    timeoutMs: number,
    maxOutputBytes: number,
    sessionId: string,
    signal?: AbortSignal | undefined,
    attemptId?: string | undefined,
    dispatch?: VerificationDispatch | undefined,
  ): Promise<TestRunOutcome>;
}
