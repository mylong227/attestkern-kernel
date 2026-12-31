import { EventSequence } from '../../foundation/eventSequence.ts';
import { SessionEventValidator, sessionStorageInstaller } from '../adapters/storage/api/eventHistory.ts';
import type { SubagentHandoff } from '../../contracts/ports/subagent/subagentHandoff.ts';
import type { SubagentExecutionPorts } from '../../contracts/ports/subagent/subagentExecutionPorts.ts';
import type { SessionEvent } from '../../contracts/ports/runtime/event/sessionEvent.ts';
import type { SubagentRequest, SubagentResult } from './subagentTypes.ts';
import type { Worktree } from './worktreeOps/worktree.ts';
import { Id } from '../util/api/identifiers.ts';
import { log } from '../util/api/logging.ts';
import { IntegrationTree } from '../autonomy/workflowIsolation/integrationTree.ts';
import { BoundedFileObserver } from '../util/api/fileAccess.ts';
import { DelegatedSandbox } from './delegatedSandbox.ts';
import type { DelegationToken } from '../../contracts/ports/runtime/delegation/delegationToken.ts';
import { DelegationChain } from '../security/api/delegation.ts';

/** 每次派生单独持有交接事实。先保存候选，释放后只追加清理结果。 */
export class SubagentHandoffJournal {
  public readonly id = Id.id('wt');
  private readonly tree = new IntegrationTree(new BoundedFileObserver());
  private parent: Awaited<ReturnType<IntegrationTree['revision']>> | undefined;
  private workspace: string | undefined;
  private childHead: string | undefined;
  private tools: readonly string[] = [];
  private expiresAt: string | undefined;
  private initial: ReturnType<DelegatedSandbox['facts']> | undefined;
  private digest: string | undefined;

  public constructor(
    private readonly ports: SubagentExecutionPorts,
    private readonly request: SubagentRequest,
    private readonly maxSteps: number,
  ) {}

  public async start(): Promise<void> {
    this.ports.authZenPolicy?.assertCurrent?.();
    try {
      this.parent = await this.tree.revision(this.ports.workspaceRoot, undefined, this.request.signal);
    } catch {
      this.request.signal?.throwIfAborted();
      log.debug('subagent.parent.unobserved', { id: this.id });
    }
  }

  public observe(worktree: Pick<Worktree, 'isolated' | 'path'>, scope: DelegatedSandbox): void {
    this.workspace = worktree.path;
    this.initial = scope.facts('allocated');
    if (worktree.isolated !== 'worktree') return;
    try {
      this.childHead = this.tree.head(worktree.path);
    } catch {
      log.debug('subagent.child.unobserved', { id: this.id });
    }
  }

  public grant(tools: readonly string[], grant?: Pick<DelegationToken, 'authority' | 'expiresAt'>): void {
    this.tools = tools.filter(name => !grant || DelegationChain.subsetOf([name], grant.authority.scopes)).sort();
    this.expiresAt = grant?.expiresAt;
  }

  public patch(digest: string): void {
    this.digest = digest;
  }

  public get base(): string | undefined {
    return this.childHead;
  }

  private budget(result: SubagentResult): SubagentHandoff['budget'] {
    const usage = this.request.delegationUsage ?? this.ports.delegationUsage;
    const snapshot = this.ports.parentBudget?.();
    const pending = snapshot?.pendingUsage ?? [];
    return {
      owner: this.request.parentSessionId, observedAt: new Date().toISOString(), maxSteps: this.maxSteps,
      ...(this.ports.turnTokenBudget !== undefined && { tokenLimit: this.ports.turnTokenBudget }),
      ...(result.usageTokens !== undefined && { usageTokens: result.usageTokens }),
      ...(usage?.maxCalls !== undefined && { remainingCalls: Math.max(0, usage.maxCalls - usage.used) }),
      ...(snapshot && { remainingUsd: snapshot.remainingUsd,
        pendingUsd: pending.some(item => item.reservedUsd === null) ? null
          : pending.reduce((sum, item) => sum + (item.reservedUsd ?? 0), 0) }),
    };
  }

  public collect(result: SubagentResult, worktree: Pick<Worktree, 'isolated'>, scope: DelegatedSandbox): SubagentHandoff {
    const state = result.writesUnrecoverable ? 'unrecoverable' : result.patchTruncated ? 'truncated'
      : !result.changedFiles?.length ? 'none' : result.patchPath && this.digest ? 'complete' : 'unrecoverable';
    return {
      schemaVersion: 1, taskId: result.sessionId, parentSessionId: this.request.parentSessionId,
      workspace: {
        id: this.id, kind: worktree.isolated,
        ...(this.parent && { parentHead: this.parent.head, parentRevision: this.parent.digest, parentDirty: this.parent.dirty }),
        ...(this.childHead && { childHead: this.childHead }),
      },
      isolation: [...(this.initial ? [this.initial] : []), scope.facts('finished')],
      policy: this.ports.authZenPolicy?.organization ?? { source: 'local' },
      tools: this.tools, ...(this.expiresAt && { expiresAt: this.expiresAt }),
      ...(worktree.isolated === 'copy' ? { readOnlyReason: 'copy' } : scope.unbound ? { readOnlyReason: 'unbound' } : {}),
      budget: this.budget(result),
      changes: { state, paths: result.changedFiles ?? [], ...(this.digest && { digest: this.digest }),
        ...(result.patchPath && { patchPath: result.patchPath }),
        ...(result.patchBytes !== undefined && { bytes: result.patchBytes }) },
      outcome: result.aborted || this.request.signal?.aborted ? 'cancelled' : result.ok ? 'completed' : 'failed',
      release: 'pending', persisted: false,
    };
  }

  public async save(result: SubagentResult, handoff: SubagentHandoff): Promise<SubagentResult> {
    const sessionId = result.sessionId;
    const unsaved = { ...result, handoff: { ...handoff, persisted: false } };
    if (sessionId === this.request.parentSessionId || !Array.isArray(result.events)) return unsaved;
    const saved = { ...handoff, persisted: true };
    const event: SessionEvent = {
      type: 'effect', id: Id.id('evt'), sessionId, timestamp: new Date().toISOString(),
      seq: EventSequence.next(result.events),
      payload: { kind: 'subagent-handoff', handoff: saved },
    };
    const events = [...result.events, event];
    const storage = this.ports.storage;
    try {
      if (!Number.isSafeInteger(event.seq)) return unsaved;
      if (this.workspace && !result.handoff?.persisted) {
        await sessionStorageInstaller.transfer(storage, this.workspace, result.events);
      }
      const append = async () => {
        // 同一存储中的子轨迹可能已存在。按恢复路径的规范形式核对 JSON 与外置附件。
        const current = await storage.load(sessionId);
        if (SessionEventValidator.prefixRelation(result.events, current) !== 'prefix'
            || (result.handoff?.persisted && current.length !== result.events.length)) return unsaved;
        if (storage.append) await storage.append(sessionId, events, current.length);
        else await storage.save(sessionId, events);
        return { ...result, events, handoff: saved };
      };
      return await (storage.withSessionLock ? storage.withSessionLock(sessionId, append) : append());
    } catch {
      log.warn('subagent.trace.persist_failed', { sessionId });
      return unsaved;
    }
  }
}
