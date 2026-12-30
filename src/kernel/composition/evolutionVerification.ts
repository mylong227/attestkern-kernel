import { AsyncLocalStorage } from 'node:async_hooks';
import type { TestCommandRunner } from '../../contracts/ports/runtime/testCommandRunner.ts';
import type { EvolutionController } from '../../contracts/ports/runtime/evolution.ts';
import type { VerificationBudget } from '../adapters/tool/verify/verificationBudget.ts';
import type { SelfVerifyPolicy } from '../adapters/tool/verify/selfVerifyPolicy.ts';

/** 让异步奖励回调仅在所属会话内消费真实命令端口和同一份验证次数。 */
export class EvolutionVerification {
  private readonly owners = new AsyncLocalStorage<{ owner: string; turnId?: string; signal?: AbortSignal }>();

  public constructor(
    private readonly runner: TestCommandRunner,
    private readonly budget: VerificationBudget,
    private readonly scope: { readonly root: string; readonly policy: SelfVerifyPolicy },
  ) {}

  public cycle(owner: string, controller: EvolutionController, turn?: { turnId: string; signal: AbortSignal }): ReturnType<EvolutionController['cycle']> {
    return this.owners.run({ owner, ...turn }, () => controller.cycle());
  }

  public async execute(command: string): Promise<boolean | undefined> {
    const current = this.owners.getStore();
    if (!current?.owner || current.signal?.aborted) return undefined;
    const { owner, turnId, signal } = current;
    const { root, policy } = this.scope;
    const scope = { owner, actor: owner + ':candidate', root, turnId };
    const attempt = await this.budget.claim(scope, policy);
    if (attempt.reason) return undefined;
    let reason = 'candidate-unavailable';
    let matched = true;
    try {
      signal?.throwIfAborted();
      const result = await this.runner.run(command, root, policy.timeoutMs, policy.maxOutputBytes, owner, signal, attempt.attemptId);
      signal?.throwIfAborted();
      matched = this.budget.matchesAttempt(attempt.attemptId, result);
      if (!matched || result.timedOut || result.truncated || result.exitCode === null) return undefined;
      reason = result.exitCode === 0 ? 'candidate-passed' : 'candidate-failed';
      return result.exitCode === 0;
    } finally {
      if (matched) await this.budget.settle(scope, attempt.runs, {
        attemptId: attempt.attemptId!,
        schemaVersion: 1, source: 'checklist', state: signal?.aborted ? 'cancelled' : 'inconclusive',
        reason: signal?.aborted ? 'cancelled' : reason,
      });
    }
  }
}
