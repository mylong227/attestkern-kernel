import type { ToolPort } from '../../contracts/ports/tool/tool/toolPort.ts';
import type { AgentResult } from '../../contracts/ports/runtime/agent/agentResult.ts';
import { SubagentEventBridge } from './subagentEventBridge.ts';
import { ToolSubset } from './toolSubset.ts';
import { RECURSION_TOOL_NAMES } from '../../contracts/ports/tool/toolNames.ts';
import { VariableChannelCompose, VariableChannelTool } from './variableChannelTool.ts';
import { ErrorMessage } from '../../foundation/errorMessage.ts';
import { Id } from '../util/api/identifiers.ts';

import { WorkflowStepResults } from '../autonomy/workflowStepResults.ts';
import type { SubagentRequest, SubagentResult } from './subagentTypes.ts';
import type { SubagentExecutionPorts } from '../../contracts/ports/subagent/subagentExecutionPorts.ts';
import type { DelegationToken } from '../../contracts/ports/runtime/delegation/delegationToken.ts';
import { DelegationChain } from '../security/api/delegation.ts';

/**
 * @beta
 * 子智能体执行器：在受限 runtime 视图上跑一条独立的 Agent 循环。
 *
 * 复用主循环意味着子代自动继承上下文压缩、工具结果外溢、FFI 原生后端等全部既有能力，
 * 无需任何重复实现——本类只负责「隔离视图的装配」与「结果的度量」。
 */
export class SubagentRunner {
  /**
   * 从子代工具视图中**强制剔除**的递归入口。
   *
   * 单一来源是 `RECURSION_TOOL_NAMES`（2026-11-01 收口：`run_goal` / `run_workflow` 的工具
   * 视图此前各剔一份更小的集合，口径漂移导致子代仍可经 `run_plan` / `delegate` /
   * `a2a_delegate` 再派生）；`SUBAGENT_TOOL_NAME` 与 `TOOL_NAMES.subagent` 同值。
   */
  private static readonly RECURSION_TOOLS: ReadonlySet<string> = RECURSION_TOOL_NAMES;

  public constructor(
    private readonly ports: SubagentExecutionPorts,
    private readonly maxSteps: number,
    private readonly observeGrant?: (tools: readonly string[], grant?: DelegationToken) => void,
  ) {}

  /** 执行子任务（致命错误转 `ok:false` 结果，**保留子代轨迹与真实 sessionId**）。 */
  public async run(request: SubagentRequest): Promise<SubagentResult> {
    const startedAt = Date.now();
    const bridge = new SubagentEventBridge();
    const delegation = this.delegationFor(request);
    const tools = this.toolViewOf(request);
    const grant = delegation ?? this.ports.delegation;
    this.observeGrant?.(tools.list().map(item => item.name), grant);
    const runtime = this.ports.childRuntime.build(
      {
        ...this.ports,
        ...(delegation !== undefined ? { delegation } : {}),
        ...(request.delegationUsage !== undefined
          ? { delegationUsage: request.delegationUsage }
          : {}),
      },
      tools,
      bridge,
      this.maxSteps,
      // 取消传播：父会话取消 → 子代在飞模型请求中止（见 cancellableModel）。
      request.signal,
      // M106 继承指令信道：委托边显式携带父代 task 原文（子代 CFI 链式懒转发洗白源）。
      request.task,
    );
    try {
      const outcome = await this.ports.childRuntime.createAgent(runtime).runTask(request.task);
      return this.resultOf(request, outcome, bridge, startedAt);
    } catch (error) {
      // 2026-11-11 审计 P2：子代理抛错原先一路冒泡到编排器，由 `failure()` 造一个**伪造**
      // sessionId + 空轨迹的结果 ⇒ `persistTrace` 直接短路（events 为空），子代整条轨迹随
      // worktree 一起删除，`trace read --session <child>` 永远查不到；`link()` 也被跳过，
      // 父会话的 childrenOf 看不到失败子代。这里就地转失败结果，带上真实 sessionId
      // （事件桥里的事件自带）与已收集事件，让编排层照常落轨迹/建父子关系。
      const events = bridge.events();
      return {
        ok: false,
        sessionId: events[0]?.sessionId ?? Id.id('sess'),
        output: '',
        steps: 0,
        durationMs: Date.now() - startedAt,
        depth: request.depth,
        events,
        error: ErrorMessage.of(error),
        truncated: true,
        aborted: request.signal?.aborted === true,
      };
    } finally {
      // 2026-12-12 CR P1-5：子代自建存储（SQLite）的句柄必须随子代理结束释放，
      // 否则长驻服务每跑一个子代理就漏一个连接（Windows 上还会锁住 worktree 目录）。
      await runtime.dispose?.();
    }
  }

  /**
   * 为子代签发/衰减委托令牌。
   *
   * 规则：显式 `request.delegation` 优先；否则有签名身份时，有父令牌则 `attenuate`
   * （scope 自动裁到父交集），无父令牌则 `issueRoot`（scope = 子代工具视图）。
   * 没有身份时返回 undefined（不伪造 token）。
   * @param request 子任务请求。
   * @returns 子代令牌；未配置身份时为 undefined。
   */
  private delegationFor(request: SubagentRequest): DelegationToken | undefined {
    if (request.delegation !== undefined) return request.delegation;
    const signer = this.ports.delegationSigner;
    if (signer === undefined) return undefined;
    const names = this.toolViewOf(request).list().map((definition) => definition.name);
    if (this.ports.delegation !== undefined) {
      const parent = this.ports.delegation;
      const scopes = names.filter((name) =>
        DelegationChain.subsetOf([name], parent.authority.scopes),
      );
      // 子令牌有效期不得超过父令牌剩余有效期（否则 verify 会判 EXPIRY_ESCALATION）。
      const remainingSeconds = Math.floor((Date.parse(parent.expiresAt) - Date.now()) / 1000);
      let childTtlSeconds: number | undefined;
      if (Number.isFinite(remainingSeconds) && remainingSeconds > 0) {
        childTtlSeconds = Math.min(300, remainingSeconds);
      }
      return DelegationChain.attenuate(parent, {
        agentId: 'subagent',
        scopes,
        ttlSeconds: childTtlSeconds,
        childSigner: signer,
        ...(this.ports.delegationTrust !== undefined
          ? {
              parentTrust: this.ports.delegationTrust,
              ...(this.ports.delegationRevocations !== undefined
                ? { revocations: this.ports.delegationRevocations }
                : {}),
            }
          : { parentSigner: signer }),
      });
    }
    return DelegationChain.issueRoot({
      principal: this.ports.delegationPrincipal ?? 'local',
      agentId: 'subagent',
      scopes: names,
      ttlSeconds: 300,
      signer,
    });
  }

  /** 子代工具视图：白名单裁剪，并强制剔除全部**再派生入口**以杜绝递归。
   *
   * 为什么要剔除三个而不是一个（2026-09-26 审计 F4）：原先只剔 `subagent`，但子代仍持有
   * `run_workflow` / `run_goal` —— 二者各自会起真 Agent 回合，于是
   * `主会话 → subagent → run_goal → agent → run_workflow → 子步` 可以走到 4 层 Agent，
   * 与「maxDepth=2」的声明不符（深度上限在生产路径上形同虚设）。
   *
   * M103 双通道：request.variables 在位时并列注入 `get_variable` 数据信道工具——
   * 子代只能经显式工具调用读取父传数据（provenance preservation）。
   */
  private toolViewOf(request: SubagentRequest): ToolPort {
    const names = request.tools ?? this.ports.tools.list().map((definition) => definition.name);
    const allowed = new Set(names.filter((name) => !SubagentRunner.RECURSION_TOOLS.has(name)));
    const base = new ToolSubset(this.ports.tools, allowed, request.parentSessionId);
    if (request.variables === undefined) {
      return base;
    }
    const channel = new VariableChannelTool(request.variables).asPort();
    return VariableChannelCompose.compose(base, channel);
  }

  /** 汇总执行结果（含耗时与完整轨迹，**并如实带上「是否做完」**）。 */
  private resultOf(
    request: SubagentRequest,
    outcome: AgentResult,
    bridge: SubagentEventBridge,
    startedAt: number,
  ): SubagentResult {
    const incomplete = WorkflowStepResults.isIncomplete(outcome);
    const error = WorkflowStepResults.recoveryReason(outcome)
      ?? (WorkflowStepResults.incompletenessPrefixOf(outcome).trim()
        || (incomplete ? '子任务未通过完成检查，请核对验证及审查证据' : ''));
    return {
      ok: !incomplete,
      ...(error ? { error, interrupted: outcome.interrupted, persisted: outcome.persisted } : {}),
      sessionId: outcome.sessionId,
      output: outcome.finalText ?? '',
      steps: outcome.steps,
      durationMs: Date.now() - startedAt,
      depth: request.depth,
      events: outcome.events.length > 0 ? outcome.events : bridge.events(),
      truncated: outcome.truncated === true,
      aborted: outcome.aborted === true,
      // 派生成本可见：父级/遥测可把子代 token 计入总账（缺省不臆造 0）。
      ...(outcome.usageTokens !== undefined ? { usageTokens: outcome.usageTokens } : {}),
      // G3-V2：验证状态一并回传（`unverified` 不得被父级读成"已验证通过"）。
      ...(outcome.verification === undefined ? {} : { verification: outcome.verification }),
      ...(outcome.review === undefined ? {} : { review: outcome.review }),
      ...(outcome.verificationState !== undefined
        ? { verificationState: outcome.verificationState }
        : {}),
    };
  }
}
