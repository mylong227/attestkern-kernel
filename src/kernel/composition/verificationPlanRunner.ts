import type { VerificationRequest } from '../../contracts/ports/runtime/completionGate/verificationRequest.ts';
import type { IntegrationRequest } from '../../contracts/ports/runtime/completionGate/integrationRequest.ts';
import type { AttestRuntime } from '../../contracts/ports/composition/attestRuntime.ts';
import { IntegrationCandidates } from './integrationCandidates.ts';
import { ParentIntegration } from './parentIntegration.ts';
import { RunManifestBuilder } from '../core/runManifestBuilder.ts';
import type { VerificationSummary } from '../../contracts/ports/runtime/completionGate/verificationSummary.ts';
import type { VerificationPlan } from '../../contracts/ports/runtime/completionGate/verificationPlan.ts';
import type { TestCommandRunner } from '../../contracts/ports/runtime/testCommandRunner.ts';
import { CompletionEvidence } from '../../foundation/completionEvidence.ts';
import { VerificationScope } from '../../foundation/verificationScope.ts';
import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import { selfVerifyCommandDetector } from '../adapters/tool/verify/selfVerifyCommandDetector.ts';
import { TestEvidenceVerdict } from '../adapters/tool/verify/testEvidenceVerdict.ts';
import { TurnEndCompletionGate } from '../adapters/tool/verify/turnEndCompletionGate.ts';
import { SelfVerifyPolicy } from '../adapters/tool/verify/selfVerifyPolicy.ts';
import { VerificationBudget } from '../adapters/tool/verify/verificationBudget.ts';
import type { StoragePort } from '../../contracts/ports/memory/storage/storagePort.ts';
import type { VerificationReconciliation } from '../../contracts/ports/runtime/completionGate/verificationReconciliation.ts';
import { sharedRewindRegistryFactory } from '../core/api/rewind.ts';
import type { WorkspaceRevision } from '../adapters/workspace/workspaceRevision.ts';
import { WorkspaceGuard } from '../util/api/workspace.ts';

/** 显式执行宿主选定的计划。预览不授予权限，每项仍走原有审批、隔离、配额和测试报告。 */
export class VerificationPlanRunner {
  private readonly budget: VerificationBudget;
  private readonly candidates: IntegrationCandidates;

  public constructor(
    private readonly root: string,
    private readonly storage: StoragePort,
    private readonly inputs: {
      readonly revision: WorkspaceRevision;
      readonly runtime: Pick<AttestRuntime, 'sandbox' | 'gate' | 'storage'>;
      readonly scope: Pick<AttestRuntime['config'], 'delegation' | 'authZenEvaluator' | 'workspaceRoot'>;
      readonly checks: Map<string, AbortController>;
      readonly guardOpen: () => void;
      readonly busy: (sessionId: string) => boolean;
      readonly runner: TestCommandRunner | undefined;
      readonly policy: SelfVerifyPolicy;
      readonly configuredCommand?: string | undefined;
    },
  ) {
    this.budget = new VerificationBudget(Date.now, storage);
    this.candidates = new IntegrationCandidates(root, storage, inputs.scope.authZenEvaluator?.organization);
  }

  public handoff(sessionId: string, taskId: string) {
    this.inputs.guardOpen();
    return this.candidates.read(sessionId, taskId);
  }

  public async integrate(sessionId: string, request: IntegrationRequest, signal?: AbortSignal) {
    this.assertIdle(sessionId);
    if (!this.inputs.runner || !this.storage.withSessionLock || typeof request.review !== 'function') {
      throw new AttestError(ErrorCode.NOT_CONFIGURED, '集成需要受控验证、独立审查和可独占存储');
    }
    if (!request.tasks.length || request.tasks.length > VerificationScope.MAX_PATHS
      || (request.additionalPaths?.length ?? 0) > VerificationScope.MAX_PATHS) {
      throw new AttestError(ErrorCode.LIMIT_EXCEEDED, '候选数量或验证范围非法');
    }
    const selected: IntegrationRequest = {
      tasks: structuredClone(request.tasks), review: request.review.bind(request),
      additionalPaths: [...(request.additionalPaths ?? [])],
      ...(request.environment && { environment: { required: true, currentId: request.environment.currentId.bind(request.environment) } }),
    };
    return this.exclusive(sessionId, signal, async (active, guard) => {
      const integration = new ParentIntegration(this.inputs.runtime, this.candidates, {
        scope: this.inputs.scope,
        budget: this.budget, policy: this.inputs.policy, revision: this.inputs.revision,
        plan: paths => selfVerifyCommandDetector.boundPlan(this.root, paths, this.inputs.configuredCommand),
        run: check => this.run(sessionId, check, active),
        current: () => { active.throwIfAborted(); guard(); this.inputs.runtime.gate.assertCurrent?.(); },
        signal: active,
      });
      return integration.execute(sessionId, selected);
    });
  }

  public forReader(summary: VerificationSummary, version: number | undefined): VerificationSummary {
    if (!CompletionEvidence.canDistribute(summary, version)) {
      throw new AttestError(ErrorCode.NOT_SUPPORTED, '读取端不兼容或验证证据不完整，拒绝分发');
    }
    return summary;
  }

  public inspectWorkspace(signal?: AbortSignal) {
    this.inputs.guardOpen();
    return this.inputs.revision.inspect(this.root, signal);
  }

  public pending(sessionId: string, actor?: string) {
    this.inputs.guardOpen();
    return this.budget.pending(sessionId, actor);
  }

  public reconcile(sessionId: string, decision: VerificationReconciliation) {
    if (decision.actor) this.assertIdle(decision.actor);
    const selected = { ...decision };
    return this.exclusive(sessionId, undefined, () => this.budget.reconcile(sessionId, selected));
  }

  public async execute(sessionId: string, request: VerificationRequest, signal?: AbortSignal): Promise<VerificationSummary> {
    this.inputs.guardOpen();
    if (!this.inputs.runner) throw new AttestError(ErrorCode.NOT_CONFIGURED, '请先配置受控验证');
    const selected = { ...request, paths: [...request.paths] };
    return this.exclusive(sessionId, signal, active => this.run(sessionId, selected, active));
  }

  private assertIdle(sessionId: string): void {
    this.inputs.guardOpen();
    if (!sessionId?.trim()) throw new AttestError(ErrorCode.INVALID_ARGUMENT, '需要会话标识');
    if (this.inputs.checks.has(sessionId) || this.inputs.busy(sessionId)) {
      throw new AttestError(ErrorCode.CONFLICT, '会话仍在执行，不能并发验证或对账');
    }
  }

  private async exclusive<T>(sessionId: string, signal: AbortSignal | undefined,
    run: (active: AbortSignal, guard: () => void) => Promise<T>) {
    this.assertIdle(sessionId);
    const controller = new AbortController();
    this.inputs.checks.set(sessionId, controller);
    try {
      const active = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
      return await sharedRewindRegistryFactory.forScope(this.storage).exclusive(this.storage, sessionId, async guard => {
        active.throwIfAborted();
        const evaluator = this.inputs.scope.authZenEvaluator;
        RunManifestBuilder.assertOrganization(await this.storage.load(sessionId), evaluator?.organization);
        evaluator?.assertCurrent?.();
        guard();
        const value = await run(active, guard);
        guard();
        return value;
      }, () => controller.abort());
    } finally {
      this.inputs.checks.delete(sessionId);
    }
  }

  private async run(sessionId: string, request: VerificationRequest, signal: AbortSignal): Promise<VerificationSummary> {
    signal.throwIfAborted();
    const { paths, planId, revision, environment } = request;
    const plan = selfVerifyCommandDetector.boundPlan(this.root, paths, this.inputs.configuredCommand);
    const checks: NonNullable<VerificationSummary['checks']>[number][] = [];
    const environmentId = this.environmentId(environment);
    const { paths: frozen, coverageId, checkSetId } = VerificationScope.planned(plan.planId!, plan.checks);
    const result = (reason: string, state: VerificationSummary['state'] = 'inconclusive'): VerificationSummary => ({
      schemaVersion: 2, source: 'host-plan', state, reason, planId: plan.planId!,
      ...(environmentId && { environmentId }),
      ...(state === 'passed' && { before: revision, revision }),
      requiredChecks: plan.checks.length, completedChecks: checks.filter(item => item.verification.state === 'passed').length,
      checks, checkSetId, coverageId,
    });
    if (planId !== plan.planId) return result('plan-changed');
    if (plan.gaps.length || !plan.checks.length) return result('plan-gaps');
    if (environment !== undefined && !environmentId) return result('environment-unverified');
    const guard = new WorkspaceGuard(this.root);
    const targets = plan.checks.map(check => ({
      check, root: guard.resolveSafe(check.directory), command: check.command,
    }));
    const retry = await this.budget.retryIndex(sessionId, targets);
    if (retry > 0) targets.unshift(...targets.splice(retry, 1));
    for (const { check, root: cwd } of targets) {
      signal.throwIfAborted();
      const current = await this.inputs.revision.inspect(this.root, signal);
      if (!current.revision) return result(current.reason);
      if (current.revision !== revision) return result('revision-changed', 'stale');
      if (selfVerifyCommandDetector.boundPlan(this.root, frozen, this.inputs.configuredCommand).planId !== planId) {
        return result('plan-changed');
      }
      const verification = await this.check(sessionId, {
        check, cwd, environment, environmentId, planId, revision, first: !checks.length,
        stillSelected: () => guard.resolveSafe(check.directory) === cwd
          && selfVerifyCommandDetector.boundPlan(this.root, frozen, this.inputs.configuredCommand).planId === planId,
      }, signal);
      checks.push({ directory: check.directory, verification: { ...verification, source: 'host-check' } });
      if (verification.state !== 'passed') return result(verification.reason, verification.state);
    }
    const latest = await this.inputs.revision.inspect(this.root, signal);
    signal.throwIfAborted();
    if (!latest.revision) return result(latest.reason);
    if (latest.revision !== revision) return result('revision-changed', 'stale');
    if (environment && this.environmentId(environment) !== environmentId) return result('environment-changed', 'stale');
    if (selfVerifyCommandDetector.boundPlan(this.root, frozen, this.inputs.configuredCommand).planId !== planId) {
      return result('plan-changed', 'stale');
    }
    const completed = result('confirmed-checks', 'passed');
    return CompletionEvidence.confirmed(completed) ? completed : result('invalid-check-evidence');
  }

  private environmentId(environment: VerificationRequest['environment']): string | undefined {
    if (!environment) return undefined;
    try {
      const value = environment.currentId();
      return value && CompletionEvidence.digest(value) ? value : undefined;
    } catch {
      return undefined;
    }
  }

  private async check(sessionId: string, input: {
    readonly check: VerificationPlan['checks'][number]; readonly cwd: string; readonly first: boolean;
    readonly planId: string; readonly revision: string; readonly stillSelected: () => boolean;
    readonly environment: VerificationRequest['environment']; readonly environmentId: string | undefined;
  }, signal: AbortSignal): Promise<VerificationSummary> {
    const { check, cwd, planId, revision, environment, environmentId } = input;
    // 冷却时间限制连续发起计划，同一计划每项仍单独扣减、审批和核对。
    const policy = SelfVerifyPolicy.from({
      ...this.inputs.policy, command: check.command, cooldownMs: input.first ? this.inputs.policy.cooldownMs : 0,
    });
    const gate = new TurnEndCompletionGate({
      workspaceRoot: cwd, policy, budget: this.budget, runner: this.inputs.runner!,
      dispatch: {
        directory: check.directory, planId,
        assertCurrent: async () => {
          signal.throwIfAborted();
          this.inputs.runtime.gate.assertCurrent?.();
          if (await this.inputs.revision.observe(this.root, signal) !== revision
            || !input.stillSelected() || (environment && this.environmentId(environment) !== environmentId)) {
            throw new AttestError(ErrorCode.CONFLICT, '审批期间验证范围发生变化');
          }
        },
      },
      observeRevision: abort => this.inputs.revision.observe(this.root, abort),
    });
    const result = await gate.assess(sessionId, signal, {
      id: planId,
      bind: summary => {
        if (environment && environmentId !== this.environmentId(environment)) {
          return { ...summary, state: 'stale', reason: 'environment-changed' };
        }
        if (summary.state === 'passed' && summary.revision !== revision) {
          return { ...summary, state: 'stale', reason: 'revision-changed' };
        }
        // 单项证据相对其执行目录，覆盖路径始终使用宿主仓库根的相对路径。
        return TestEvidenceVerdict.bind(summary, {
          schemaVersion: 1, planId, gaps: [], checks: [{ ...check, directory: '.' }],
        });
      },
    });
    return result.verification;
  }
}
