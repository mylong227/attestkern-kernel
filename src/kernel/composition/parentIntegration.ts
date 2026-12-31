import { EventSequence } from '../../foundation/eventSequence.ts';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AttestRuntime } from '../../contracts/ports/composition/attestRuntime.ts';
import type { IntegrationRequest } from '../../contracts/ports/runtime/completionGate/integrationRequest.ts';
import type { IntegrationReport } from '../../contracts/ports/runtime/completionGate/integrationReport.ts';
import type { VerificationRequest } from '../../contracts/ports/runtime/completionGate/verificationRequest.ts';
import type { VerificationSummary } from '../../contracts/ports/runtime/completionGate/verificationSummary.ts';
import type { VerificationPlan } from '../../contracts/ports/runtime/completionGate/verificationPlan.ts';
import type { SessionEvent } from '../../contracts/ports/runtime/event/sessionEvent.ts';
import { TOOL_NAMES } from '../../contracts/ports/tool/toolNames.ts';
import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import { CompletionEvidence } from '../../foundation/completionEvidence.ts';
import { WorkflowCompletion } from '../../foundation/workflowCompletion.ts';
import { VerificationScope } from '../../foundation/verificationScope.ts';
import { Shape } from '../../foundation/shape/shape.ts';
import { InterruptedToolCalls } from '../core/interruptedToolCalls.ts';
import { EffectExecutor } from '../core/effects/effectExecutor.ts';
import { WorkspaceGuard } from '../util/api/workspace.ts';
import { log } from '../util/api/logging.ts';
import { WorkflowIsolationCreator } from '../autonomy/workflowIsolation/workflowIsolationCreator.ts';
import type { VerificationBudget } from '../adapters/tool/verify/verificationBudget.ts';
import type { SelfVerifyPolicy } from '../adapters/tool/verify/selfVerifyPolicy.ts';
import type { WorkspaceRevision } from '../adapters/workspace/workspaceRevision.ts';
import type { IntegrationCandidates } from './integrationCandidates.ts';

/** 一个会话占用期内只处理一份集成清单。父树应用与最终核验共用工作区写租约。 */
export class ParentIntegration {
  private readonly root: string;
  private verification?: VerificationSummary;
  private review: IntegrationReport['review'];
  private revision: string | undefined;
  private reason = '';
  private reserved = false;

  public constructor(
    private readonly runtime: Pick<AttestRuntime, 'sandbox' | 'gate' | 'storage'>,
    private readonly candidates: IntegrationCandidates,
    private readonly checks: {
      readonly scope: Pick<AttestRuntime['config'], 'delegation' | 'authZenEvaluator' | 'workspaceRoot'>;
      readonly budget: VerificationBudget;
      readonly policy: SelfVerifyPolicy;
      readonly revision: WorkspaceRevision;
      readonly signal: AbortSignal;
      current(): void;
      plan(paths: readonly string[]): VerificationPlan;
      run(request: VerificationRequest): Promise<VerificationSummary>;
    },
  ) {
    this.root = checks.scope.workspaceRoot;
  }

  public async execute(parent: string, request: IntegrationRequest): Promise<IntegrationReport> {
    this.checks.current();
    const history = await this.runtime.storage.load(parent);
    const tasks = new Set(request.tasks.map(item => item.taskId));
    if (this.checks.scope.delegation || InterruptedToolCalls.suspendedRequestsOf(history).length) {
      throw new AttestError(ErrorCode.CONFLICT, '集成需要无挂起请求的父级宿主');
    }
    for (const { type, payload } of history) {
      if (type === 'effect' && Shape.isObject(payload) && payload['kind'] === 'parent-integration'
        && Array.isArray(payload['tasks']) && payload['tasks'].some(id => tasks.has(id))) {
        throw new AttestError(ErrorCode.CONFLICT, '该候选已进入应用流程，请先核对原记录');
      }
    }
    const target = new WorkflowIsolationCreator().create(this.root);
    try {
      await target.capture();
      const { coverage, ...manifest } = await this.candidates.stage(parent, request, target);
      const environmentId = request.environment?.currentId();
      const ensure = () => {
        this.checks.current();
        if (request.environment && (!CompletionEvidence.digest(environmentId) || environmentId !== request.environment.currentId())) {
          throw new AttestError(ErrorCode.CONFLICT, '验证环境已改变');
        }
      };
      const status = await target.commit(undefined, {
        signal: this.checks.signal, guard: ensure,
        authorize: async () => {
          ensure();
          const preview = this.checks.plan(coverage);
          if (preview.gaps.length || !preview.checks.length) {
            this.reason = 'plan-gaps';
            throw new AttestError(ErrorCode.NOT_READY, '验证计划不完整');
          }
          await this.authorize(parent, manifest);
          const guard = new WorkspaceGuard(this.root);
          const targets = preview.checks.map(item => ({ root: guard.resolveSafe(item.directory), command: item.command }));
          if (!await this.checks.budget.permitsPlan(parent, targets, this.checks.policy)) {
            this.reason = 'budget-unavailable';
            throw new AttestError(ErrorCode.BUDGET_EXCEEDED, '验证预算不可用');
          }
          ensure();
          await this.record(parent, { ...manifest, state: 'pending', reason: 'application-reserved',
            applied: false, deliverable: false, persisted: true });
          this.reserved = true;
        },
        verify: async () => {
          await this.record(parent, { ...manifest, applied: true, deliverable: false, persisted: true,
            state: 'pending', reason: 'awaiting-verification' });
          return this.verify(request, coverage, manifest.patchId);
        },
        confirm: async () => {
          const checkRevision = async () => {
            if (await this.checks.revision.observe(this.root, this.checks.signal) !== this.revision
              || this.checks.plan(coverage).planId !== this.verification!.planId) {
              this.reason = 'revision-changed';
              throw new AttestError(ErrorCode.CONFLICT, '保存确认期间父树或验证计划发生变化');
            }
            ensure();
          };
          // 存档只确认被审查的版本。当前可交付性必须由写后复核决定，不能靠补写撤销。
          await this.record(parent, { ...manifest, state: 'confirmed', applied: true, persisted: true,
            deliverable: false, reason: 'revision-recorded', revision: this.revision!, verification: this.verification!,
            review: this.review }, checkRevision);
          await checkRevision();
        },
      });
      const report: IntegrationReport = {
        ...manifest, applied: status.applied === true, deliverable: status.deliverable === true,
        state: status.deliverable ? 'confirmed' : status.applied ? 'failed' : 'not-applied',
        reason: status.deliverable ? 'confirmed' : this.reason || status.reason || status.state,
        persisted: true, ...(status.conflicts && { conflicts: status.conflicts }),
        ...(this.revision && { revision: this.revision }), ...(this.verification && { verification: this.verification }),
        ...(this.review && { review: this.review }),
      };
      if (!this.reserved) return { ...report, persisted: false };
      if (report.deliverable) return report;
      try {
        await this.record(parent, report);
        return report;
      } catch {
        return { ...report, persisted: false, deliverable: false, state: report.applied ? 'pending' : 'not-applied', reason: 'not-saved' };
      }
    } finally {
      target.discard();
    }
  }

  private async authorize(parent: string, manifest: Pick<IntegrationReport, 'paths' | 'id' | 'patchId'>): Promise<void> {
    for (const [index, path] of manifest.paths.entries()) {
      this.checks.current();
      const denied = await this.runtime.gate.gate({
        name: TOOL_NAMES.writeFile, id: manifest.id + '-' + index,
        arguments: { path, patchId: manifest.patchId, integrationId: manifest.id },
      }, parent, this.checks.signal);
      if (denied) throw new AttestError(ErrorCode.PERMISSION_DENIED, '父工作区写入未获批准');
    }
    const effects = new EffectExecutor({ sandbox: this.runtime.sandbox }, log);
    await effects.writeFiles(manifest.paths.map(path => join(this.root, path)), '父工作区集成', async () => undefined);
  }

  private async verify(request: IntegrationRequest, paths: readonly string[], patchId: string): Promise<boolean> {
    this.checks.current();
    const { signal } = this.checks;
    const revision = await this.checks.revision.observe(this.root, signal);
    this.revision = revision;
    const plan = this.checks.plan(paths);
    if (!revision || !plan.planId || plan.gaps.length || !plan.checks.length) return false;
    const verification = await this.checks.run({ paths, revision, planId: plan.planId,
      ...(request.environment && { environment: request.environment }) });
    this.verification = verification;
    if (!CompletionEvidence.confirmed(verification) || verification.coverageId !== VerificationScope.paths(paths)) {
      this.reason = verification.reason;
      return false;
    }
    this.checks.current();
    const active = AbortSignal.any([signal, AbortSignal.timeout(this.checks.policy.timeoutMs)]);
    const stopped = Promise.withResolvers<never>();
    const cancel = () => stopped.reject(new AttestError(ErrorCode.TIMEOUT, '父级审查取消或超时'));
    active.addEventListener('abort', cancel, { once: true });
    this.reason = 'review-incomplete';
    try {
      active.throwIfAborted();
      const review = await Promise.race([request.review({
        paths: [...paths], patchId, revision, coverageId: verification.coverageId, signal: active,
      }), stopped.promise]);
      if (!CompletionEvidence.reviewed(review) || review.patchId !== patchId || review.revision !== revision
        || review.coverageId !== verification.coverageId
        || WorkflowCompletion.reasons({ verification, review }, { verification: true, review: true }).length) return false;
      this.review = structuredClone(review);
      this.reason = 'revision-changed';
      if (this.checks.plan(paths).planId !== plan.planId || await this.checks.revision.observe(this.root, signal) !== revision) return false;
      this.reason = '';
      return true;
    } finally {
      active.removeEventListener('abort', cancel);
    }
  }

  private async record(parent: string, report: IntegrationReport, beforeAppend?: () => Promise<void>): Promise<void> {
    const storage = this.runtime.storage;
    const events = await storage.load(parent);
    const seq = EventSequence.next(events);
    if (!Number.isSafeInteger(seq)) throw new AttestError(ErrorCode.LIMIT_EXCEEDED, '事件序号已达上限');
    const entry: SessionEvent = {
      type: 'effect', id: randomUUID(), sessionId: parent, timestamp: new Date().toISOString(),
      seq, payload: {
        kind: 'parent-integration', ...report, organization: this.checks.scope.authZenEvaluator?.organization ?? { source: 'local' },
      },
    };
    if (beforeAppend) await beforeAppend();
    if (storage.append) await storage.append(parent, [...events, entry], events.length);
    else await storage.save(parent, [...events, entry]);
  }
}
