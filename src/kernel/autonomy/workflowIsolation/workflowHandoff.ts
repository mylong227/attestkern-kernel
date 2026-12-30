import type { WorkflowDef } from '../../../contracts/ports/autonomy/workflowDef.ts';
import type { SubagentExecutionPorts } from '../../../contracts/ports/subagent/subagentExecutionPorts.ts';
import type { SubagentResult } from '../../../contracts/ports/subagent/subagentResult.ts';
import { DelegatedSandbox } from '../../subagent/delegatedSandbox.ts';
import { SubagentHandoffJournal } from '../../subagent/subagentHandoffJournal.ts';
import { worktreeOps } from '../../subagent/worktreeOps.ts';
import { WorkflowRunner, type WorkflowRunnerOptions } from '../workflowRunner.ts';
import type { WorkflowResult } from '../workflowTypes/workflowResult.ts';
import { WorkflowIsolationCreator } from './workflowIsolationCreator.ts';
import { log } from '../../util/api/logging.ts';

/** 工具正在占用父会话，只保存候选。由宿主在会话空闲后显式请求父级验收。 */
export class WorkflowHandoff {
  public constructor(private readonly ports: SubagentExecutionPorts, private readonly parent: string) {}

  public async run(def: WorkflowDef, options: WorkflowRunnerOptions): Promise<WorkflowResult> {
    const journal = new SubagentHandoffJournal(this.ports, {
      task: '', parentSessionId: this.parent, depth: 1, signal: options.signal,
    }, this.ports.maxSteps);
    await journal.start();
    const isolation = new WorkflowIsolationCreator().create(this.ports.workspaceRoot);
    const workspace = { path: isolation.root, isolated: 'worktree' as const };
    const scope = new DelegatedSandbox(this.ports.sandbox, isolation.root);
    let saved: SubagentResult | undefined;
    let outcome: WorkflowResult;
    let released = false;
    try {
      journal.observe(workspace, scope);
      const ports = scope.ports(this.ports, isolation.root);
      const grants = new Set<string>();
      const runner = new WorkflowRunner(ports, { ...options,
        observeTools: names => { for (const name of names) grants.add(name); },
      }, this.ports.childRuntime);
      outcome = await runner.run(def);
      journal.grant([...grants], ports.delegation);
      const result: SubagentResult = {
        ok: outcome.ok, sessionId: journal.id, steps: outcome.steps.length, events: [],
        depth: 1, durationMs: 0, output: '', usageTokens: outcome.usageTokens,
      };
      let captured = result;
      try {
        const changes = await worktreeOps.collectChanges(isolation.root, journal.base);
        if (changes.files.length) {
          const artifact = await worktreeOps.persistChanges(this.ports.workspaceRoot, result.sessionId, changes);
          journal.patch(artifact.digest);
          captured = { ...result, changedFiles: changes.files, patchPath: artifact.relativePath,
            patchBytes: artifact.bytes, patchTruncated: changes.truncated };
        }
      } catch {
        captured = { ...result, writesUnrecoverable: true };
      }
      saved = await journal.save(captured, journal.collect(captured, workspace, scope));
    } finally {
      scope.release();
      try {
        isolation.discard();
        released = true;
      } catch {
        log.warn('workflow.cleanup.failed', { id: journal.id });
      }
    }
    saved = await journal.save(saved, { ...saved.handoff!, release: released ? 'released' : 'failed' });
    const handoff = saved.handoff!;
    if (handoff.changes.state === 'none' && handoff.persisted && released) return outcome;
    return {
      ...outcome, ok: false, blackboard: {}, integration: {
        ok: false, state: 'requires-verification', applied: false, deliverable: false, taskId: journal.id,
        paths: handoff.changes.paths, reason: !handoff.persisted ? 'not-saved' : !released ? 'cleanup-failed' : handoff.changes.state,
        ...(saved.patchPath && { patchPath: saved.patchPath }),
      },
    };
  }
}
