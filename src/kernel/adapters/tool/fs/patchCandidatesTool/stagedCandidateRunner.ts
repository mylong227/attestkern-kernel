import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { TestCommandRunner } from '../../../../../contracts/ports/runtime/testCommandRunner.ts';
import type { ToolContext } from '../../../../../contracts/ports/tool/tool/toolContext.ts';
import { ErrorMessage } from '../../../../../foundation/errorMessage.ts';
import { TextBom } from '../../../../../foundation/textBom.ts';
import type { SelfVerifyPolicy } from '../../verify/selfVerifyPolicy.ts';
import type { Candidate } from './candidate.ts';
import type { CandidateRun } from "./candidateRun.ts";
import { StagingWorkspace } from './stagingWorkspace.ts';
import { StagingWorkspaceProvisioner } from './stagingWorkspaceProvisioner.ts';

/**
 * 单候选的隔离试跑器（`PatchCandidatesTool` 的 staging 分支）。
 *
 * 职责单一：核对真实目标未被外部改动 → 复制工作区 → 写候选 → 跑测试 → 清理。
 * 真实工作区只读；胜出候选的最终写回仍由 `PatchCandidatesTool` 负责。
 */
export class StagedCandidateRunner {
  public constructor(
    private readonly readText: (file: string) => Promise<string>,
    private readonly now: () => number,
    private readonly staging: Pick<StagingWorkspaceProvisioner, 'provision'> = new StagingWorkspaceProvisioner(),
  ) {}

  /**
   * 在隔离拷贝里跑一个候选。
   *
   * @param options 候选 / 命令 / 预算 / 上下文 / 执行器。
   * @returns 测试结果。
   */
  public async run(options: {
    readonly root: string;
    readonly candidate: Candidate;
    readonly command: SelfVerifyPolicy;
    readonly timeoutMs: number;
    readonly deadline: number;
    readonly context: ToolContext;
    readonly runner: TestCommandRunner;
  }): Promise<CandidateRun> {
    const { root, candidate, command, timeoutMs, deadline, context, runner } = options;
    const remaining = deadline - this.now();
    // 时间维度不可稳定构造（前序候选已耗尽 600s 总预算）。
    /* v8 ignore next 8 */
    if (remaining <= 0) {
      return {
        index: candidate.index,
        passed: false,
        exitCode: null,
        timedOut: true,
        note: '总测试预算耗尽，未运行',
      };
    }
    const stale = await this.staleTarget(root, candidate);
    if (stale !== undefined) {
      return { index: candidate.index, passed: false, exitCode: null, timedOut: false, note: stale };
    }
    let arena: StagingWorkspace | undefined;
    try {
      arena = new StagingWorkspace(await this.staging.provision(root));
      await arena.apply(candidate.outputs);
      // 拷贝本身也吃总预算：拷贝完成后按**剩余**预算重算，绝不把负值/超预算透给执行器。
      const effectiveTimeout = Math.max(1, Math.min(timeoutMs, deadline - this.now()));
      const outcome = await runner.run(
        command.command,
        arena.path,
        effectiveTimeout,
        command.maxOutputBytes,
        context.sessionId,
        context.signal,
      );
      const passed = outcome.exitCode === 0 && !outcome.timedOut && outcome.truncated !== true;
      return {
        index: candidate.index,
        passed,
        exitCode: outcome.exitCode,
        timedOut: outcome.timedOut,
        note: passed
          ? `测试通过（隔离工作区）`
          : outcome.timedOut
            ? `超时（${String(timeoutMs)}ms）`
            : `失败（exit=${String(outcome.exitCode ?? 'null')}，truncated=${String(outcome.truncated === true)}）`,
      };
    } catch (error) {
      return {
        index: candidate.index,
        passed: false,
        exitCode: null,
        timedOut: false,
        note: `未运行：隔离试验工作区或测试执行器失败（${String(ErrorMessage.of(error))}）`,
      };
    } finally {
      await arena?.cleanup();
    }
  }

  /**
   * 隔离试跑前的只读核对：候选计算后目标被外部改动 ⇒ 放弃，不拿旧原文覆盖。
   *
   * @param root 真实工作区根。
   * @param candidate 已试算候选。
   * @returns 可读原因；未变时为 undefined。
   */
  private async staleTarget(root: string, candidate: Candidate): Promise<string | undefined> {
    for (const [target, original] of candidate.originals) {
      // 与 `FileWriteLeaseHandle.read` / `prepareCandidate` 同一口径：读入剥掉 UTF-8 BOM。
      // 不剥会把「带 BOM 的目标」误判成“计算后被修改”，隔离试跑对这类文件永远拒绝。
      const current = await this.readText(resolve(root, target))
        .then((text) => TextBom.strip(text))
        .catch(() => undefined);
      if (current !== original) {
        return `目标 ${target} 在候选计算后被修改，已放弃写入（请重读后重发候选）`;
      }
    }
    return undefined;
  }
}

export const stagedCandidateRunner = new StagedCandidateRunner(
  (file) => readFile(file, 'utf8'),
  () => Date.now(),
  new StagingWorkspaceProvisioner(),
);
