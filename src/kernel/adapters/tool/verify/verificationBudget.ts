import { createHash, randomUUID } from 'node:crypto';
import type { StoragePort } from '../../../../contracts/ports/memory/storage/storagePort.ts';
import type { SessionEvent } from '../../../../contracts/ports/runtime/event/sessionEvent.ts';
import type { VerificationSummary } from '../../../../contracts/ports/runtime/completionGate/verificationSummary.ts';
import { Shape } from '../../../../foundation/shape/shape.ts';
import { AttestError, ErrorCode } from '../../../../contracts/errors/attestError.ts';
import type { CompletionGate } from '../../../../contracts/ports/runtime/completionGate/completionGate.ts';
import type { SelfVerifyPolicy } from './selfVerifyPolicy.ts';

/** 运行时内按会话预占验证命令，写后验证与回合末验证共用同一计数规则。 */
export class VerificationBudget {
  public static readonly MAX_TRACKED_SESSIONS = 256;
  private readonly sessions = new Map<string, { runs: number; at: number }>();

  public constructor(private readonly now: () => number = Date.now, private readonly storage?: StoragePort) {}

  /** 父子共享次数，执行结论只属于各自的会话。锁内预占先落盘，异常退出不能退回次数。 */
  public async claim(scope: { owner: string; actor: string; root: string; turnId?: string | undefined }, policy: Pick<SelfVerifyPolicy, 'command' | 'cooldownMs' | 'maxRunsPerSession'>): Promise<{
    readonly runs: number;
    readonly reason?: 'budget-exhausted' | 'budget-capacity' | 'budget-unavailable' | 'cooldown';
    readonly failed?: boolean;
    readonly attemptId?: string;
  }> {
    const { owner, actor, root } = scope;
    if (!this.storage) return this.reserve(owner, policy);
    const store = this.storage;
    const denied = { runs: 0, reason: 'budget-unavailable' as const };
    if (!store.withSessionLock) return denied;
    const key = 'verification_budget:' + this.identity(owner);
    try {
      return await store.withSessionLock(key, async () => {
        const history = await store.load(key);
        const current = this.read(key, history, this.identity(actor));
        const target = this.identity(JSON.stringify([root, policy.command]));
        if (current.failed && current.target !== target) {
          return { ...denied, runs: current.runs, failed: true };
        }
        if (Array.from(current.pending.values()).some(entry => entry.actor === this.identity(actor))) {
          const reason = current.runs >= policy.maxRunsPerSession ? 'budget-exhausted' as const : denied.reason;
          return { reason, runs: current.runs, failed: current.failed };
        }
        const previous = this.sessions.get(owner);
        if (previous && current.runs < previous.runs) return denied;
        // 持久化会话以独占锁内的账本为准。只在写入期间保留本实例的预占。
        if (current.runs) this.sessions.set(owner, { runs: current.runs, at: current.at });
        const reservation = this.reserve(owner, policy);
        const at = this.sessions.get(owner)?.at;
        this.sessions.delete(owner);
        if (reservation.reason || at === undefined) return { ...reservation, failed: current.failed };
        const attemptId = randomUUID();
        const entry = this.event(key, history.length, {
          run: reservation.runs, at, actor: this.identity(actor), target, status: 'reserved', attemptId,
          ...(scope.turnId && { turnId: scope.turnId }),
          remainingRuns: policy.maxRunsPerSession - reservation.runs,
        });
        await store.save(key, [...history, entry]);
        return { ...reservation, attemptId, failed: current.failed };
      });
    } catch {
      return denied;
    }
  }

  /** 额外检查使用同一会话的预占和结算规则，不能单独刷新次数。 */
  /** 收尾前读取上轮遗留的失败或未确认执行，不消耗新额度。 */
  public async blocker(owner: string): Promise<string | undefined> {
    const issue = await this.priorIssue(owner);
    if (issue === 'previous-failure') return '先前的验证失败尚未解除';
    if (issue === 'pending-verification') return '先前的验证执行仍需对账';
    return issue && '无法核对先前的验证记录';
  }

  public async priorIssue(owner: string, includeChecklist = false): ReturnType<NonNullable<CompletionGate['priorIssue']>> {
    if (!this.storage) return undefined;
    const key = 'verification_budget:' + this.identity(owner);
    try {
      const history = await this.storage.load(key);
      const actors = includeChecklist ? [owner, this.checklistActor(owner)] : [owner];
      for (const name of actors) {
        const actor = this.identity(name);
        const current = this.read(key, history, actor);
        if (current.failed) return 'previous-failure';
        if ([...current.pending.values()].some(entry => entry.actor === actor)) return 'pending-verification';
      }
      return undefined;
    } catch {
      return 'budget-unavailable';
    }
  }

  private checklistActor(owner: string): string {
    return owner + ':checklist';
  }

  public additional(root: string, policy: Pick<SelfVerifyPolicy, 'cooldownMs' | 'maxRunsPerSession'>):
    NonNullable<CompletionGate['withBudget']> {
    return async (sessionId, command, run, turnId) => {
      const scope = { owner: sessionId, actor: this.checklistActor(sessionId), root, turnId };
      const { reason, runs, failed, attemptId } = await this.claim(scope, { ...policy, command });
      const remainingRuns = Math.max(0, policy.maxRunsPerSession - runs);
      if (reason) {
        return {
          verification: { schemaVersion: 1, source: 'checklist', state: 'not-run', reason, remainingRuns },
          blocker: failed ? '先前的验证失败尚未解除' : '必要的额外检查未获执行额度',
        };
      }
      // 未收到终态时保留 pending。恢复必须先核对原执行。
      const result = await run(attemptId).catch(async (error: Error) => {
        await this.settle(scope, runs, { schemaVersion: 1, source: 'checklist', state: 'inconclusive', reason: 'interrupted' });
        throw error;
      });
      await this.settle(scope, runs, result.verification);
      return { ...result, verification: { ...result.verification, remainingRuns } };
    };
  }

  public async settle(scope: { owner: string; actor: string }, run: number, outcome: VerificationSummary): Promise<void> {
    const store = this.storage;
    if (!store) return;
    const key = 'verification_budget:' + this.identity(scope.owner);
    const actor = this.identity(scope.actor);
    if (!store.withSessionLock) throw new AttestError(ErrorCode.CONFLICT, '验证预算缺少独占锁');
    await store.withSessionLock(key, async () => {
      const history = await store.load(key);
      const current = this.read(key, history, actor);
      const reservation = current.pending.get(run);
      if (reservation?.actor !== actor) throw new AttestError(ErrorCode.CONFLICT, '验证预算没有匹配的预占');
      const status = outcome.state === 'passed' || outcome.state === 'failed' ? outcome.state : 'inconclusive';
      const entry = this.event(key, history.length, {
        ...reservation, run, at: this.now(), status,
        outcome: outcome.state, reason: outcome.reason,
        ...(outcome.planId && { planId: outcome.planId }),
        ...(outcome.coverageId && { coverageId: outcome.coverageId }),
      });
      await store.save(key, [...history, entry]);
    });
  }

  private identity(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }

  private event(key: string, index: number, payload: {
    run: number; at: number; actor: string; target: string; status: string;
    attemptId?: string | undefined; turnId?: string | undefined; remainingRuns?: number | undefined;
    outcome?: string; reason?: string; planId?: string; coverageId?: string;
  }): SessionEvent {
    return { sessionId: key, seq: index + 1, type: 'system', timestamp: new Date(payload.at).toISOString(),
      id: key + '-' + (index + 1), payload };
  }

  private static readonly row = Shape.objectOf({
    run: Shape.isNonNegativeInt, at: Shape.isNonNegativeInt, actor: Shape.matching(/^[0-9a-f]{64}$/u),
    target: Shape.matching(/^[0-9a-f]{64}$/u),
    turnId: Shape.optional(Shape.isString), attemptId: Shape.optional(Shape.isString),
    remainingRuns: Shape.optional(Shape.isNonNegativeInt),
    status: Shape.literal('reserved', 'passed', 'failed', 'inconclusive'),
  });

  private read(key: string, history: readonly SessionEvent[], actor: string) {
    const pending = new Map<number, {
      actor: string; target: string; turnId: string | undefined; attemptId: string | undefined; remainingRuns: number | undefined;
    }>();
    let runs = 0;
    let at = 0;
    let failed = false;
    let target: string | undefined;
    let lastVerdict = 0;
    for (const [index, event] of history.entries()) {
      const row = event.payload;
      if (!VerificationBudget.row(row) || event.sessionId !== key || event.type !== 'system'
        || event.seq !== index + 1 || event.id !== key + '-' + (index + 1)
        || (row.status === 'reserved' ? row.run !== runs + 1
          : pending.get(row.run)?.actor !== row.actor || pending.get(row.run)?.target !== row.target
            || pending.get(row.run)?.turnId !== row.turnId || pending.get(row.run)?.attemptId !== row.attemptId
            || pending.get(row.run)?.remainingRuns !== row.remainingRuns)) {
        throw new AttestError(ErrorCode.STORAGE_CORRUPT, '验证预算记录不一致');
      }
      if (row.status === 'reserved') {
        pending.set(++runs, {
          actor: row.actor, target: row.target, turnId: row.turnId, attemptId: row.attemptId, remainingRuns: row.remainingRuns,
        });
        at = row.at;
      } else {
        pending.delete(row.run);
        if (row.actor === actor && row.run > lastVerdict && row.status !== 'inconclusive') {
          lastVerdict = row.run;
          failed = row.status === 'failed';
          target = row.target;
        }
      }
    }
    return { runs, at, failed, target, pending };
  }

  /** 先同步占用再开始异步验证，防止同一会话并发绕过次数与冷却。 */
  public reserve(sessionId: string, policy: Pick<SelfVerifyPolicy, 'command' | 'cooldownMs' | 'maxRunsPerSession'>): {
    readonly reason?: 'budget-exhausted' | 'cooldown' | 'budget-capacity';
    readonly runs: number;
  } {
    const last = this.sessions.get(sessionId);
    const runs = last?.runs ?? 0;
    // 未结算的预算不能随缓存淘汰而重置。容量耗尽后只拒绝未登记的会话。
    if (!last && this.sessions.size >= VerificationBudget.MAX_TRACKED_SESSIONS) {
      return { runs, reason: 'budget-capacity' };
    }
    if (runs >= policy.maxRunsPerSession) {
      return { runs, reason: 'budget-exhausted' };
    }
    const at = this.now();
    if (last && at - last.at < policy.cooldownMs) return { runs, reason: 'cooldown' };
    this.sessions.set(sessionId, { runs: runs + 1, at });
    return { runs: runs + 1 };
  }
}
