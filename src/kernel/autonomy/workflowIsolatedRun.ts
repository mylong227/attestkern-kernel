import { join } from 'node:path';
import type { SubagentExecutionPorts } from '../../contracts/ports/subagent/subagentExecutionPorts.ts';
import { log } from '../util/api/logging.ts';
import { EffectExecutor } from '../core/api/workflow.ts';
import { DelegatedSandbox } from '../subagent/delegatedSandbox.ts';
import { WorkflowHandoff } from './workflowIsolation/workflowHandoff.ts';
import type { WorkflowIsolatedRunOptions } from "./workflowIsolatedRun/workflowIsolatedRunOptions.ts";
import type { WorkflowIntegration } from './workflowIsolation/workflowIntegration.ts';
import { WorkflowIsolationCreator } from './workflowIsolation/workflowIsolationCreator.ts';
import { WorkflowRunner, type WorkflowRunnerOptions } from './workflowRunner.ts';
import type { WorkflowDef } from '../../contracts/ports/autonomy/workflowDef.ts';
import type { WorkflowResult } from './workflowTypes/workflowResult.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';
export type { WorkflowIsolatedRunOptions } from "./workflowIsolatedRun/workflowIsolatedRunOptions.ts";

/**
 * 隔离运行外壳（2026-10-29，A5）：worktree 的创建 / 成功应用 / 失败丢弃 / 收尾。
 *
 * 2026-11-22 收敛：应用回主工作区前必须逐路径过沙箱（`guard`）——旧实现成功即
 * `git apply`，是 ToolGate 之外的一条写旁路。
 */
export class WorkflowIsolatedRun {
  /**
   * 在隔离 worktree 中跑完整工作流（成功且过门禁才把改动应用回主工作区）。
   * @param ports 子智能体端口集（workspaceRoot 指向主工作区）。
   * @param options runner 选项（`persist:true` 暂不支持，会 fail-closed）。
   * @param def 工作流定义。
   * @returns 工作流结果。
   */
  public static async runWorkflow(
    ports: SubagentExecutionPorts,
    options: WorkflowRunnerOptions,
    def: WorkflowDef,
  ): Promise<WorkflowResult> {
    if (options.persist === true) {
      throw new AttestError(ErrorCode.NOT_SUPPORTED, `workflow 隔离暂不支持 persist（运行日志写在工作区外会丢失）`);
    }
    if (ports.requireParentVerification) {
      if (!options.verificationSessionId?.trim()) {
        throw new AttestError(ErrorCode.INVALID_ARGUMENT, '隔离工作流交接需要父会话编号');
      }
      return new WorkflowHandoff(ports, options.verificationSessionId).run(def, options);
    }
    const guard = async (paths: readonly string[]): Promise<void> => {
      // 2026-12-12 CR2 M8：只读/报告型工作流没有改动，空写集不得被判「写入目标不能为空」。
      if (paths.length === 0) return;
      const effects = new EffectExecutor({ sandbox: ports.sandbox }, log);
      await effects.writeFiles(
        paths.map((path) => join(ports.workspaceRoot, path)),
        'workflow 隔离提交',
        async () => undefined,
      );
    };
    const result = await WorkflowIsolatedRun.run(
      { isolate: true, repoRoot: ports.workspaceRoot, guard, verifyIntegration: options.verifyIntegration },
      async (root) => {
        const scope = new DelegatedSandbox(ports.sandbox, root);
        try {
          const runner = new WorkflowRunner(scope.ports(ports, root), options, ports.childRuntime);
          return await runner.run(def);
        } finally {
          scope.release();
        }
      },
    );
    return result.integration?.ok === false ? { ...result, blackboard: {} } : result;
  }

  /**
   * 在隔离（或非隔离）工作区里执行一次运行。
   * @param options 隔离开关、主仓根与可选提交门禁。
   * @param body 运行体（收到本次应使用的工作区根）。
   * @returns 隔离步骤与父树验收全部通过才交付。
   */
  public static async run<T extends { readonly ok: boolean }>(
    options: WorkflowIsolatedRunOptions,
    body: (root: string) => Promise<T>,
  ): Promise<Omit<T, 'ok'> & { readonly ok: boolean; readonly integration?: WorkflowIntegration }> {
    const isolation = options.isolate
      ? new WorkflowIsolationCreator().create(options.repoRoot)
      : undefined;
    try {
      await isolation?.capture();
      const result = await body(isolation?.root ?? options.repoRoot);
      if (isolation !== undefined) {
        if (result.ok) {
          // 提交前逐路径门禁：拒绝即抛错，finally 负责丢弃 worktree，主工作区零改动。
          const paths = isolation.changedPaths();
          await options.guard?.(paths);
          const integration = await isolation.commit(options.verifyIntegration);
          return { ...result, ok: integration.ok, integration };
        } else {
          isolation.discard();
        }
      }
      return result;
    } finally {
      isolation?.discard();
    }
  }
}
