import { createHash, randomUUID } from 'node:crypto';
import type { StoragePort } from '../../../../contracts/ports/memory/storage/storagePort.ts';
import type { SessionEvent } from '../../../../contracts/ports/runtime/event/sessionEvent.ts';
import type { VerificationSummary } from '../../../../contracts/ports/runtime/completionGate/verificationSummary.ts';
import type { VerificationReconciliation } from '../../../../contracts/ports/runtime/completionGate/verificationReconciliation.ts';
import { Shape } from '../../../../foundation/shape/shape.ts';
import { HistoryBranch } from '../../../../foundation/historyBranch.ts';
import { AttestError, ErrorCode } from '../../../../contracts/errors/attestError.ts';
import type { CompletionGate } from '../../../../contracts/ports/runtime/completionGate/completionGate.ts';
import type { SelfVerifyPolicy } from './selfVerifyPolicy.ts';

/** 运行时内按会话预占验证命令，写后验证与回合末验证共用同一计数规则。 */
export class VerificationBudget {
  public static readonly MAX_TRACKED_SESSIONS = 256;
  private readonly transient = new Map<string, readonly SessionEvent[]>();

  public constructor(private readonly now: () => number = Date.now, private readonly storage?: StoragePort) {}

  /** 父子共享次数，执行结论只属于各自的会话。锁内预占先落盘，异常退出不能退回次数。 */
  public async claim(scope: { owner: string; actor: string; root: string; turnId?: string | undefined }, policy: Pick<SelfVerifyPolicy, 'command' | 'cooldownMs' | 'maxRunsPerSession'>): Promise<{
    readonly runs: number;
    readonly reason?: 'budget-exhausted' | 'budget-capacity' | 'budget-unavailable' | 'cooldown';
    readonly failed?: boolean;
    readonly attemptId?: string;
  }> {
    const { owner, actor, root } = scope;
    const denied = { runs: 0, reason: 'budget-unavailable' as const };
    try {
      const key = await this.ledgerKey(owner);
      return await this.update(key, (history, append) => {
        const current = this.read(key, history, scope);
        const target = this.identity(JSON.stringify([root, policy.command]));
        if (current.failed && current.target !== target) {
          return { ...denied, runs: current.runs, failed: true };
        }
        const runs = current.runs;
        if (!this.storage && !runs && this.transient.size >= VerificationBudget.MAX_TRACKED_SESSIONS) {
          return { runs, reason: 'budget-capacity' as const };
        }
        if (runs >= policy.maxRunsPerSession) return { runs, failed: current.failed, reason: 'budget-exhausted' as const };
        const at = this.now();
        if (runs && at - current.at < policy.cooldownMs) return { runs, failed: current.failed, reason: 'cooldown' as const };
        if (Array.from(current.pending.values()).some(entry => entry.actor === this.identity(actor))) {
          return { reason: denied.reason, runs, failed: current.failed };
        }
        const reservation = { runs: runs + 1 };
        const attemptId = randomUUID();
        const entry = this.event(key, history.length, {
          run: reservation.runs, at, owner: this.identity(owner), actor: this.identity(actor), target, status: 'reserved', attemptId,
          ...(scope.turnId && { turnId: scope.turnId }),
          remainingRuns: policy.maxRunsPerSession - reservation.runs,
        });
        append(entry);
        return { ...reservation, attemptId, failed: current.failed };
      });
    } catch {
      return denied;
    }
  }

  /** 收尾前读取上轮遗留的失败或未确认执行，不消耗新额度。 */
  public async blocker(owner: string): Promise<string | undefined> {
    const issue = await this.priorIssue(owner);
    if (issue === 'previous-failure') return '先前的验证失败尚未解除';
    if (issue === 'pending-verification') return '先前的验证执行仍需对账';
    return issue && '无法核对先前的验证记录';
  }

  public async priorIssue(owner: string, includeChecklist = false): ReturnType<NonNullable<CompletionGate['priorIssue']>> {
    try {
      const key = await this.ledgerKey(owner);
      const history = await this.load(key);
      const actors = includeChecklist ? [owner, this.checklistActor(owner)] : [owner];
      for (const name of actors) {
        const actor = this.identity(name);
        const current = this.read(key, history, { owner, actor: name });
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
        await this.settle(scope, runs, { schemaVersion: 1, source: 'checklist', state: 'inconclusive',
          reason: 'interrupted', attemptId: attemptId! });
        throw error;
      });
      if (!this.matchesAttempt(attemptId, result.verification)) {
        return { verification: this.mismatch('checklist'), blocker: '额外验证返回的尝试编号不匹配' };
      }
      await this.settle(scope, runs, result.verification);
      return { ...result, verification: { ...result.verification, remainingRuns } };
    };
  }

  /** 应用前检查整份计划的额度，逐项派发仍由原有账本核准。 */
  public async permitsPlan(owner: string, plan: number | readonly { root: string; command: string }[], policy: SelfVerifyPolicy): Promise<boolean> {
    const key = await this.ledgerKey(owner);
    const current = this.read(key, await this.load(key), { owner, actor: owner });
    const checks = typeof plan === 'number' ? plan : plan.length;
    if (current.failed && (typeof plan === 'number' || !plan.some(item =>
      this.identity(JSON.stringify([item.root, item.command])) === current.target))) return false;
    return !current.pending.size && checks > 0 && current.runs + checks <= policy.maxRunsPerSession
      && (!current.runs || this.now() - current.at >= policy.cooldownMs);
  }

  /** 先复验原失败目标，不能用另一个子包的成功清除它。锁内 claim 仍会核对实际状态。 */
  public async retryIndex(owner: string, targets: readonly { root: string; command: string }[]): Promise<number> {
    const key = await this.ledgerKey(owner);
    const current = this.read(key, await this.load(key), { owner, actor: owner });
    return current.failed
      ? targets.findIndex(item => this.identity(JSON.stringify([item.root, item.command])) === current.target)
      : -1;
  }

  /** 运行器返回值必须回显本次编号，内部中断则由持有预占的一方带上原号。 */
  public matchesAttempt(expected: string | undefined, outcome: { readonly attemptId?: string }): boolean {
    return Boolean(expected) && expected === outcome.attemptId;
  }

  public mismatch(source: VerificationSummary['source']): VerificationSummary {
    return { schemaVersion: 1, source, state: 'inconclusive', reason: 'attempt-mismatch' };
  }

  /** 只返回原预占的非秘密标识。未知执行不得因查询或时间推移自动解除。 */
  public async pending(owner: string, actor = owner) {
    const key = await this.ledgerKey(owner);
    const identity = this.identity(actor);
    const current = this.read(key, await this.load(key), { owner, actor });
    return [...current.pending].filter(([, row]) => row.actor === identity).map(([run, row]) => ({
      run, attemptId: row.attemptId, turnId: row.turnId, targetId: row.target, remainingRuns: row.remainingRuns,
    }));
  }

  /** 宿主核实外部执行已经停止后收尾。不得制造成功证据、退款或解除历史失败。 */
  public async reconcile(owner: string, decision: VerificationReconciliation): Promise<void> {
    const { run, attemptId, targetId, disposition } = decision;
    if (!attemptId || !targetId || !Number.isSafeInteger(run) || run <= 0
      || !['not-dispatched', 'confirmed-failed', 'ended-unverified'].includes(disposition)) {
      throw new AttestError(ErrorCode.INVALID_ARGUMENT, '缺少可核对的原验证尝试或终止依据');
    }
    await this.settle({ owner, actor: decision.actor ?? owner, targetId }, run, {
      schemaVersion: 1, source: 'turn-end', state: disposition === 'confirmed-failed' ? 'failed' : 'inconclusive',
      reason: disposition, attemptId,
    });
  }

  public async settle(scope: { owner: string; actor: string; targetId?: string }, run: number, outcome: VerificationSummary): Promise<void> {
    const key = await this.ledgerKey(scope.owner);
    const actor = this.identity(scope.actor);
    await this.update(key, (history, append) => {
      const current = this.read(key, history, scope);
      const reservation = current.pending.get(run);
      if (reservation?.actor !== actor || (scope.targetId !== undefined && scope.targetId !== reservation.target)
        || !this.matchesAttempt(reservation.attemptId, outcome)) {
        throw new AttestError(ErrorCode.CONFLICT, '验证预算没有匹配的预占');
      }
      const status = outcome.state === 'passed' || outcome.state === 'failed' ? outcome.state : 'inconclusive';
      const entry = this.event(key, history.length, {
        ...reservation, run, at: this.now(), status,
        outcome: outcome.state, reason: outcome.reason,
        ...(outcome.planId && { planId: outcome.planId }),
        ...(outcome.coverageId && { coverageId: outcome.coverageId }),
      });
      append(entry);
    });
  }

  /** 只为历史分支读取来源。旧预算与普通会话使用原键，检查结果仍由 actor 隔离。 */
  private async ledgerKey(owner: string): Promise<string> {
    if (owner.startsWith(HistoryBranch.PREFIX)) {
      const root = HistoryBranch.owner(owner, await this.load(owner));
      if (!root) throw new AttestError(ErrorCode.STORAGE_CORRUPT, '分支预算来源缺失或不一致');
      owner = root;
    }
    return 'verification_budget:' + this.identity(owner);
  }

  private identity(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }

  private event(key: string, index: number, payload: {
    run: number; at: number; owner?: string | undefined; actor: string; target: string; status: string;
    attemptId?: string | undefined; turnId?: string | undefined; remainingRuns?: number | undefined;
    outcome?: string; reason?: string; planId?: string; coverageId?: string;
  }): SessionEvent {
    return { sessionId: key, seq: index + 1, type: 'system', timestamp: new Date(payload.at).toISOString(),
      id: key + '-' + (index + 1), payload };
  }

  private static readonly row = Shape.objectOf({
    run: Shape.isNonNegativeInt, at: Shape.isNonNegativeInt, actor: Shape.matching(/^[0-9a-f]{64}$/u),
    owner: Shape.optional(Shape.matching(/^[0-9a-f]{64}$/u)),
    target: Shape.matching(/^[0-9a-f]{64}$/u),
    turnId: Shape.optional(Shape.isString), attemptId: Shape.optional(Shape.isString),
    remainingRuns: Shape.optional(Shape.isNonNegativeInt),
    status: Shape.literal('reserved', 'passed', 'failed', 'inconclusive'),
  });

  private read(key: string, history: readonly SessionEvent[], scope: { owner: string; actor: string }) {
    const actor = this.identity(scope.actor);
    const owner = this.identity(scope.owner);
    // 分支功能上线前，旧记录只属于账本自身。受托执行者也须由原账本持有人对账。
    const owned = (value: string | undefined): boolean =>
      value === undefined ? key === 'verification_budget:' + owner : value === owner;
    const pending = new Map<number, {
      owner: string | undefined;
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
          : pending.get(row.run)?.owner !== row.owner ||
            pending.get(row.run)?.actor !== row.actor || pending.get(row.run)?.target !== row.target
            || pending.get(row.run)?.turnId !== row.turnId || pending.get(row.run)?.attemptId !== row.attemptId
            || pending.get(row.run)?.remainingRuns !== row.remainingRuns)) {
        throw new AttestError(ErrorCode.STORAGE_CORRUPT, '验证预算记录不一致');
      }
      if (row.status === 'reserved') {
        pending.set(++runs, {
          owner: row.owner, actor: row.actor, target: row.target, turnId: row.turnId, attemptId: row.attemptId, remainingRuns: row.remainingRuns,
        });
        at = row.at;
      } else {
        pending.delete(row.run);
        if (owned(row.owner) && row.actor === actor && row.run > lastVerdict && row.status !== 'inconclusive') {
          lastVerdict = row.run;
          failed = row.status === 'failed';
          target = row.target;
        }
      }
    }
    // 次数与冷却跨分支累计。只允许查询和结算本会话名下的预占。
    for (const [run, row] of pending) if (!owned(row.owner)) pending.delete(run);
    return { runs, at, failed, target, pending };
  }

  private async load(key: string): Promise<readonly SessionEvent[]> {
    return this.storage ? this.storage.load(key) : this.transient.get(key) ?? [];
  }

  /** 两种后端共用账本规则。内存分支同步读改写，不在预占和提交之间让出执行权。 */
  private async update<T>(key: string, mutate: (
    history: readonly SessionEvent[], append: (entry: SessionEvent) => void,
  ) => T): Promise<T> {
    const store = this.storage;
    if (!store) {
      const history = this.transient.get(key) ?? [];
      return mutate(history, entry => this.transient.set(key, [...history, entry]));
    }
    if (!store.withSessionLock) throw new AttestError(ErrorCode.CONFLICT, '验证预算缺少独占锁');
    return store.withSessionLock(key, async () => {
      const history = await store.load(key);
      const additions: SessionEvent[] = [];
      const result = mutate(history, entry => additions.push(entry));
      if (additions.length) await store.save(key, [...history, ...additions]);
      return result;
    });
  }
}
