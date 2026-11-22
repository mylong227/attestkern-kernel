import { join } from 'node:path';
import { WorkflowIsolation } from './workflowIsolation.ts';
import { WorkflowRunner, type WorkflowRunnerOptions } from './workflowRunner.ts';
import type { WorkflowDef, WorkflowResult } from './workflowTypes.ts';
import type { SubagentPortsShape } from '../../contracts/ports/subagent/subagentPortsShape.ts';
import { KernelTexts } from '../util/kernelTexts.ts';

/** 隔离运行选项（禁布尔旗标参数：隔离/主仓/提交门禁各就各位）。 */
export interface WorkflowIsolatedRunOptions {
  /** 是否启用 worktree 隔离。 */
  readonly isolate: boolean;
  /** 主工作区根。 */
  readonly repoRoot: string;
  /** 提交前逐路径门禁（拒绝即抛错，主工作区保持不变）。 */
  readonly guard?: ((paths: readonly string[]) => Promise<void>) | undefined;
}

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
    ports: SubagentPortsShape,
    options: WorkflowRunnerOptions,
    def: WorkflowDef,
  ): Promise<WorkflowResult> {
    if (options.persist === true) {
      throw new Error(KernelTexts.get('workflowIsolatedRun.runWorkflow.error.1'));
    }
    const guard = async (paths: readonly string[]): Promise<void> => {
      for (const path of paths) {
        const decision = await ports.sandbox.check({
          kind: 'file_write',
          target: join(ports.workspaceRoot, path),
        });
        if (!decision.allowed) {
          throw new Error(
            KernelTexts.get('workflowIsolatedRun.commit.denied', {
              arg0: path,
              arg1: decision.reason ?? String(decision.category ?? ''),
            }),
          );
        }
      }
    };
    return await WorkflowIsolatedRun.run(
      { isolate: true, repoRoot: ports.workspaceRoot, guard },
      async (root) => {
        const runner = new WorkflowRunner({ ...ports, workspaceRoot: root }, options);
        return await runner.run(def);
      },
    );
  }

  /**
   * 在隔离（或非隔离）工作区里执行一次运行。
   * @param options 隔离开关、主仓根与可选提交门禁。
   * @param body 运行体（收到本次应使用的工作区根）。
   * @returns 运行结果（原样透传）。
   */
  public static async run<T extends { readonly ok: boolean }>(
    options: WorkflowIsolatedRunOptions,
    body: (root: string) => Promise<T>,
  ): Promise<T> {
    const isolation = options.isolate ? WorkflowIsolation.create(options.repoRoot) : undefined;
    try {
      const result = await body(isolation?.root ?? options.repoRoot);
      if (isolation !== undefined) {
        if (result.ok) {
          // 提交前逐路径门禁：拒绝即抛错，finally 负责丢弃 worktree，主工作区零改动。
          if (options.guard !== undefined) await options.guard(isolation.changedPaths());
          isolation.commit();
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
