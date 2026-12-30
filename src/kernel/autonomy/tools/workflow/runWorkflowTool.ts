import { ErrorMessage } from '../../../../foundation/errorMessage.ts';
import type { ToolCall } from '../../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../../../contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolResult } from '../../../../contracts/ports/tool/tool/toolResult.ts';

import {
  WorkflowRunner,
  DEFAULT_WORKFLOW_CONCURRENCY,
  WorkflowCycleError,
  WorkflowSpecError,
} from '../../workflowRunner.ts';
import { WorkflowRunLog } from '../../workflowRunLog.ts';
import { WorkflowStepStatuses } from '../../workflowStepStatuses.ts';
import type { WorkflowDef } from '../../../../contracts/ports/autonomy/workflowDef.ts';
import type { WorkflowResult } from '../../workflowTypes/workflowResult.ts';
import { RUN_WORKFLOW_TOOL_NAME } from '../../workflowToolNames.ts';
import { WorkflowIsolatedRun } from '../../workflowIsolatedRun.ts';
import type { SubagentExecutionPorts } from '../../../../contracts/ports/subagent/subagentExecutionPorts.ts';
import { ToolOutputLeak } from '../../../core/api/toolPolicy.ts';
import { ToolTexts } from '../../../util/api/toolMessages.ts';
import { HarnessTexts } from '../../../core/api/messages.ts';
import { log } from '../../../util/api/logging.ts';

/** 模型面 run_workflow 工具：派生一次进程内 DAG 工作流（多步依赖编排 + 受控条件 + 断点续跑）。 */
export class RunWorkflowTool {
  /** 单次工作流调用的步骤上限（模型自拟 spec 不得展开无界任务）。 */
  public static readonly MAX_WORKFLOW_STEPS = 50;

  /** 工具定义。 */
  public readonly definition: ToolDefinition = {
    name: RUN_WORKFLOW_TOOL_NAME,
    description: ToolTexts.description(RUN_WORKFLOW_TOOL_NAME),
    parameters: {
      type: 'object',
      properties: {
        spec: {
          type: 'object',
          description:
            ToolTexts.parameter(RUN_WORKFLOW_TOOL_NAME, 'spec'),
        },
        resume: {
          type: 'string',
          description:
            ToolTexts.parameter(RUN_WORKFLOW_TOOL_NAME, 'resume'),
        },
        isolate: {
          type: 'boolean',
          description:
            ToolTexts.parameter(RUN_WORKFLOW_TOOL_NAME, 'isolate'),
        },
      },
      required: [],
    },
  };

  /**
   * @param ports 子智能体端口束（工作流各步骤以受限会话运行所需依赖）。
   */
  public constructor(private readonly ports: SubagentExecutionPorts) {}

  /**
   * resume 续跑档指令信道完整性预检（M110，review-r17 P2-1 盲区收口）：存档 step
   * prompts 不在本次实参 ⇒ 执行器级 CFI 无从提取——此处从存档**预读**（不持锁）逐条
   * × 当前会话最近工具输出重查。enforce 命中 ⇒ denied 文案（先于任何子会话产生）；
   * shadow 命中 ⇒ 留证告警放行；off / 无 assessor / 无不可信能力 / 无命中 ⇒ 放行。
   *
   * 诚实边界（review-r18 P1-1 → M112 闭合）：模型面路径（经执行器）用实时闭包
   * （recorder 同源、零滞后）——滞后仅存于直连 API 形态（无执行器上下文，回退 storage
   * 快照；宿主职责口径维持登记）。
   *
   * fail-soft：评估/取文异常按放行（与执行器 assessCapflow 同款口径）；**存档缺失/
   * 损坏（WorkflowSpecError）原样上抛**——由 handle 的既有 catch 转为工具错误，绝不
   * 静默放行一个读不出来的存档（review-r18 P3-1 分流）。
   * @param runId 续跑运行 id。
   * @param context 工具上下文（实时闭包优先；回退 storage 快照）。
   * @returns denied = 拒绝文案（enforce 命中）；requireSpecHash = 预检所读快照的
   *   specHash（review-r18 P1-2：传 runner 锁内复验，绑定被查 prompts 与执行 spec）；
   *   shadowRules = 影子档命中 ruleId（留证可断言）。
   */
  private async resumeCfiCheckOf(
    runId: string,
    context: ToolContext,
  ): Promise<{ denied?: string; requireSpecHash?: string; shadowRules: readonly string[] }> {
      // review-r19 P2-2：read/hashSpec 在 fail-soft 区**之外**——存档损坏（WorkflowSpecError）
      // 自然上抛、其余异常也不吞 requireSpecHash（预检对象与执行 spec 的绑定绝不静默失效）。
      const assessor = this.ports.capflowAssessor;
      const replay = new WorkflowRunLog(this.ports.workspaceRoot).read(runId);
      const requireSpecHash = WorkflowRunLog.hashSpec(replay.header.spec);
      const shadowRules: string[] = [];
      if (assessor?.assessInstructionChannel === undefined) {
        return { requireSpecHash, shadowRules };
      }
      try {
        // M112：实时闭包优先（执行器 recorder 同源——同批/本步输出即刻可见）；直连 API
        // 无闭包时回退 storage 快照（write-behind 滞后边界维持登记）。
        const live = context.capflowSessionContext?.();
        const recentOutputs =
          live?.recentOutputs ??
          ToolOutputLeak.recentOutputsOf(await this.ports.storage.load(context.sessionId));
        const inheritedSources = live?.inheritedSources;
        for (const step of replay.header.spec.steps) {
          const prompt = String(step.prompt ?? '').trim();
          if (prompt === '') continue;
          const decision = assessor.assessInstructionChannel({
            task: prompt,
            recentOutputs,
            ...(inheritedSources !== undefined ? { inheritedSources } : {}),
          });
          if (decision.blocked) {
            return {
              denied: HarnessTexts.runtime('capflowCfiDeniedResume', {
                detail: decision.detail ?? decision.ruleId ?? 'cfi',
              }),
              requireSpecHash,
              shadowRules,
            };
          }
          if (decision.ruleId !== undefined) {
            log.warn('tool.capflow.cfi_shadow', { tool: RUN_WORKFLOW_TOOL_NAME, runId, rule: decision.ruleId });
            shadowRules.push(decision.ruleId);
          }
        }
      } catch (error) {
        log.warn('tool.capflow.cfi_assess_failed', { tool: RUN_WORKFLOW_TOOL_NAME, runId, error: String(error) });
      }
      return { requireSpecHash, shadowRules };
  }

  /** 校验并运行（或续跑）工作流。
   * @param call 工具调用（实参含 spec 工作流定义，或 resume＝续跑的 runId）。
   * @param context 工具上下文（本工具读其 signal：父会话取消信号，用于下传子步）。
   * @returns 执行结果：spec 非法/含环/规格与 runId 不匹配/步骤失败/父取消返回失败；成功附各步骤结果渲染文本。
   */
  public async handle(call: ToolCall, context: ToolContext): Promise<ToolResult> {
    const resumeArg = call.arguments['resume'];
    const spec = call.arguments['spec'];
    if (resumeArg !== undefined && typeof resumeArg !== 'string') {
      return { callId: call.id, ok: false, error: `resume 必须是字符串（上次结果的 runId）` };
    }
    if (resumeArg === undefined && !this.isWorkflowSpec(spec)) {
      return { callId: call.id, ok: false, error: `缺少工作流定义: spec.steps（数组）` };
    }
    const def = this.isWorkflowSpec(spec) ? (spec as WorkflowDef) : undefined;
    if (def !== undefined && def.steps.length === 0) {
      return { callId: call.id, ok: false, error: `工作流至少需包含一个步骤` };
    }
    if (def !== undefined && def.steps.length > RunWorkflowTool.MAX_WORKFLOW_STEPS) {
      return {
        callId: call.id,
        ok: false,
        error: `工作流步骤数 ${String(def.steps.length)} 超过上限 ${String(RunWorkflowTool.MAX_WORKFLOW_STEPS)}——拒绝一次工具调用展开无界任务`,
      };
    }
    const isolate = call.arguments['isolate'] === true;
    if (isolate && resumeArg !== undefined) {
      return { callId: call.id, ok: false, error: `isolate 与 resume 不能同时使用` };
    }
    // M110 resume 续跑档 CFI 闭合（review-r17 P2-1 盲区收口）：存档 prompts 不在本次实参
    // ⇒ 执行器级 CFI 无从提取——此处从存档预读逐条 × 当前会话窗口重查，先于任何子会话。
    // review-r18 P1-2：预检所读快照的 specHash 传给 runner，锁内复验一致才继续——被查的
    // prompts 与实际执行的 spec 逐字节绑定（消除 S0/S1 混态窗口）。
    let requireSpecHash: string | undefined;
    if (resumeArg !== undefined) {
      try {
        const check = await this.resumeCfiCheckOf(resumeArg, context);
        if (check.denied !== undefined) {
          return { callId: call.id, ok: false, error: check.denied };
        }
        requireSpecHash = check.requireSpecHash;
      } catch (error) {
        // 存档读取失败必须转成工具错误（与同函数既有 catch 同口径），不能逃出 handle。
        return { callId: call.id, ok: false, error: ErrorMessage.of(error) };
      }
    }
    try {
      const options = {
        // 非法 maxConcurrency 由 WorkflowRunner 构造期 fail-closed 拒绝（下方 catch 转为工具错误），
        // 绝不留给并发闸门永久挂起。
        maxConcurrency: def?.maxConcurrency ?? DEFAULT_WORKFLOW_CONCURRENCY,
        verificationSessionId: context.verificationSessionId ?? context.sessionId,
        // 取消传播：父会话取消 → 不再启动新步骤，在飞步骤的模型请求一并中止。
        signal: context.signal,
        // 生产入口开启运行存档（库级默认 false＝零写盘）：这是 resume 与事后审计的前提。
        persist: !isolate,
      } as const;
      const result =
        isolate && def !== undefined
          ? await WorkflowIsolatedRun.runWorkflow(this.ports, options, def)
          : await (resumeArg !== undefined
              ? new WorkflowRunner(this.ports, options, this.ports.childRuntime).resume(resumeArg, def, requireSpecHash)
              : new WorkflowRunner(this.ports, options, this.ports.childRuntime).run(def as WorkflowDef));
      // `run()` 正常返回 ≠ 全部步骤成功：成败事实是 `result.ok`（含「上游依赖失败被跳过」的传递失败，
      // 但不含「条件未满足」的设计内跳过）。失败时把同一份渲染文本放进 `error`——
      // `ContextAssembler.toolContentOf` 对 ok=false 只渲染 error，放进 output 模型就看不到失败原因
      // （语义与同族 `subagentTool` 的失败分支对齐）。
      const rendered = this.render(result);
      // 派生成本回灌父回合账本：工作流步骤真实烧掉的 token 不因成败而消失。
      if (result.usageTokens !== undefined) context.onDerivedUsage?.(result.usageTokens);
      return result.ok
        ? { callId: call.id, ok: true, output: rendered }
        : { callId: call.id, ok: false, error: rendered };
    } catch (error) {
      if (error instanceof WorkflowCycleError || error instanceof WorkflowSpecError) {
        return { callId: call.id, ok: false, error: error.message };
      }
      return {
        callId: call.id,
        ok: false,
        error: ErrorMessage.of(error),
      };
    }
  }

  /**
   * 判断实参是否是合法的「有步骤」的工作流定义形状。
   *
   * @param spec 工具实参里的 spec。
   * @returns 形状合法为 true。
   */
  private isWorkflowSpec(spec: unknown): boolean {
    return (
      spec !== undefined &&
      typeof spec === 'object' &&
      spec !== null &&
      Array.isArray((spec as Partial<WorkflowDef>).steps)
    );
  }

  /** 渲染工作流结果为带元信息的文本。
   * @param result 工作流运行结果（整体成败 + 各步骤明细 + runId）。
   * @returns 首行总体状态 + 运行 id/续跑提示 + 每步骤一行（按终态带标签）。
   */
  private render(result: WorkflowResult): string {
    const integration = result.integration;
    const handoff = integration?.taskId ? `，任务 ${integration.taskId}（${integration.reason}）` : '';
    const artifact = integration?.patchPath ? `，补丁已保留在 ${integration.patchPath}` : '，没有可确认的补丁';
    const head = integration && !integration.ok
      ? `父工作区未通过集成验收（${integration.state}）${integration.applied ? '，变更已应用，请人工核对' : '，未应用'}${handoff}${artifact}`
      : integration?.deliverable === false ? '隔离步骤已完成，父工作区尚未严格验收'
        : result.ok ? '工作流全部完成' : '工作流存在失败步骤';
    const resumedNote =
      result.resumed.length > 0
        ? `｜续跑复用 ${String(result.resumed.length)} 步：${String(result.resumed.join(`、`))}`
        : '';
    const tailHint = result.ok || integration
      ? ''
      : `\n\n可续跑：run_workflow({ resume: "${String(result.runId)}" })（只读步骤可复用，写入步骤需要宿主核对）`;
    const lines = result.steps.map((step) => {
      // 同 `SubagentTool.render`（2026-10-01 审计对齐）：截断/熔断不是成功，必须显式标注，
      // 否则模型（与调用方）会把兜底摘要读成该步的真实结论。
      const status =
        step.truncated === true
          ? ` ⚠️ 未完成：达步数上限（结论可能不完整）`
          : step.aborted === true
            ? ` ⚠️ 未完成：被失控熔断/取消`
            : '';
      const label = WorkflowStepStatuses.labelOf(step.status);
      if (step.status === 'done') {
        return `[${step.id}] ${label}${status} ${step.output ?? ''}`;
      }
      const pending = step.rollback?.skipped.map(entry => `${entry.path}（${entry.reason}）`);
      const suffix = pending?.length ? `｜未回滚 ${pending.join('、')}` : '';
      return `[${String(step.id)}] ${String(label)}｜${String(step.error ?? `失败`)}${suffix}`;
    });
    return `${String(head)}（runId: ${String(result.runId)}${String(resumedNote)}）\n${String(lines.join('\n'))}${String(tailHint)}`;
  }
}
