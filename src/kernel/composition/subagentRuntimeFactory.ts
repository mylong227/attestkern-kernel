import { TurnDiffTracker } from '../core/install/turn.ts';
import { configBuilder } from '../config/configBuilder.ts';
import { Agent } from './agent.ts';
import type { EventPort } from '../../contracts/ports/runtime/eventPort.ts';
import type { ToolPort } from '../../contracts/ports/tool/tool/toolPort.ts';

import { SUBAGENT_MODULES } from './moduleManifest.ts';
import { RuntimeStartupPorts } from './runtimeStartupPorts.ts';
import { ApprovalSuspendPolicy } from '../core/approvalSuspendPolicy.ts';
import { log } from '../util/logger.ts';
import { ToolIntentPolicy } from '../util/toolIntentPolicy.ts';
import { ToolGate } from './toolGate.ts';
import { ToolResourceGate } from '../core/toolResourceGate.ts';

import { ToolDiscovery } from '../search/toolDiscovery.ts';
import { Bm25MemoryIndex } from '../adapters/retrieval/bm25MemoryIndex.ts';
import { SkillRegistry } from '../skill/skillRegistry.ts';
import { sharedRepoMapEnginePool } from '../context/repoMap/repoMapEnginePool.ts';
import { FileScratchpad } from '../adapters/memory/fileScratchpad.ts';
import { MemoryTodo } from '../adapters/todo/memoryTodo.ts';
import { MemoryPlan } from '../adapters/plan/memoryPlan.ts';
import { DefaultUserResponder } from '../adapters/user/defaultUserResponder.ts';
import { sessionStorageInstaller } from '../adapters/storage/install/session.ts';
import { ConfigSnapshotComposer } from './configSnapshotComposer.ts';
import { CancellableModel } from '../subagent/cancellableModel.ts';
import { ConfigSections } from '../../contracts/ports/config/configSections.ts';
import type { ResolvedConfig } from '../../contracts/ports/config/resolvedConfig.ts';
import type { AttestRuntime } from '../../contracts/ports/composition/attestRuntime.ts';
import type { SubagentPortsShape } from '../../contracts/ports/subagent/subagentPortsShape.ts';

/**
 * @beta
 * 子智能体运行时工厂：为单个子代构造隔离的 runtime 视图。
 *
 * 与父运行时共享 model/approvals（复用连接与策略），沙箱按子根 `rescope`
 * （无法重建时如实沿用父根），并换掉 tools（受限子集）、events（内部桥接）、
 * storage（重定位到隔离工作树下），独立设置步数上限，从而使子代自动继承压缩、
 * Spill、FFI 原生后端等全部既有能力，同时避免多个子代并发改写共享存储。
 */
export class SubagentRuntimeFactory {
  /** 工作流和子任务共用公开 Agent 装配。 */
  public createAgent(runtime: AttestRuntime): Agent {
    return new Agent(runtime);
  }

  /** 构造子代 runtime 视图。 */
  public build(
    ports: SubagentPortsShape,
    tools: ToolPort,
    events: EventPort,
    maxSteps: number,
    signal?: AbortSignal,
    inheritedTask?: string,
    trackWrites = false,
  ): AttestRuntime {
    const storage = sessionStorageInstaller.forSubagent(ports.storage, ports.workspaceRoot);
    // 自建的隔离存储（JSONL/SQLite）由本工厂拥有：运行时 dispose 时关闭句柄；
    // 宿主注入的端口原样透传时**不代关**（共享存储不能被先结束的子代理关掉）。
    const ownsStorage = storage !== ports.storage;
    let storageClosed = false;
    const closeStorage = (): void => {
      if (!ownsStorage || storageClosed) return;
      storageClosed = true;
      storage.close?.();
    };
    try {
      const attachmentSpiller = sessionStorageInstaller.attachments(storage);
      // 取消传播：父取消 → 在飞请求中止（未注入信号时逐字沿用原模型，零行为变更）。
      const model = signal === undefined ? ports.model : CancellableModel.cancellableModel(ports.model, signal);
      // 计划门禁继承（2026-10-01）：子代与父级共用 plan/planMode，否则 --plan 可被委派绕过。
      const planMode = ports.planMode ?? false, plan = ports.plan ?? new MemoryPlan();
      // 2026-12-12 CR R4/p09-1：按子根重建的沙箱必须是**运行时唯一实例**——`runtime.sandbox`
      // （StepRunner/EffectExecutor）、`ToolGate.sandbox`（逐工具裁决）与容器注册三处共用同一个；
      // 此前只有 `config.sandbox` 被替换（全仓无读点），执行面仍是父根沙箱。
      const sandbox = ports.sandbox.rescope?.(ports.workspaceRoot) ?? ports.sandbox;
      const { startup } = ports;
      const intentPolicyMode = startup?.intentPolicyMode ?? ToolIntentPolicy.modeOf(undefined);
      const turnDiff = trackWrites ? new TurnDiffTracker() : undefined;
      const config: ResolvedConfig = {
        ...(turnDiff && { turnDiffTracker: turnDiff, hooks: configBuilder.buildHooks(turnDiff, ports.workspaceRoot) }),
        ...this.inheritedPolicyOf(ports),
        workspaceRoot: ports.workspaceRoot,
        maxSteps,
        goalMaxIterations: ports.goalMaxIterations,
        model,
        storage,
        approvals: ports.approvals,
        // 子代理工作在**自己的根**（worktree/拷贝树）：沙箱必须按子根重建，
        // 否则路径裁决按父根放行/拒绝，隔离承诺与事实不符（无法重建的实现需显式降级）。
        sandbox,
        escalation: ports.escalation,
        elevatedSandbox: ports.elevatedSandbox,
        events,
        tools,
        spill: ports.spill,
        spiller: ports.spiller,
        ...(attachmentSpiller !== undefined ? { attachmentSpiller } : {}),
        planMode,
        // todo/responder 透传（2026-11-01 接线收口）：todo 必须与 `todo_write` 写入的端口同源，
        // 否则子代自己的「待办未完成」纠偏永远读空表；responder 透传防重建工具集时提问退化为占位答案。
        userResponder: ports.userResponder ?? new DefaultUserResponder(),
        todo: ports.todo ?? new MemoryTodo(),
        plan,
        discovery: new ToolDiscovery(),
        retrieval: new Bm25MemoryIndex(),
        longTermMemory: ports.longTermMemory,
        repoMapContext: sharedRepoMapEnginePool.engine(),
        scratchpad: new FileScratchpad(() => ports.workspaceRoot),
        memoryExtractor: undefined,
        skillRegistry: new SkillRegistry(),
        // 子代系统提示（2026-10-06 第六十一轮）：原先整体缺省 ⇒ 子代 `systemPrompt` 实测为 0 token，
        // 连"自己在什么平台、shell 是 cmd 还是 bash"都不知道，于是按 POSIX 试错并把"命令不存在"
        // 误判成"隔离 shell 不可用"回传主代理。这里只透传组合根给的**运行环境段**（见端口注释）。
        fragments: ports.fragments,
        // M100：父级 capflow assessor 共享实例透传（子 observe 感染整树）；缺省未配置。
        ...(ports.capflowAssessor !== undefined ? { capflowAssessor: ports.capflowAssessor } : {}),
        // M106：委托边携带父 task 原文（子代 CFI 洗白源；根会话不入源）。
        ...(inheritedTask !== undefined ? { capflowInheritedTask: inheritedTask } : {}),
      };
      // 预算降档信号只属于主运行时，子代配置不继承该可选端口。
      const installed = new RuntimeStartupPorts(SUBAGENT_MODULES).assemble(startup, config);
      return {
        config: ConfigSections.freeze(config),
        ...installed,
        ...(turnDiff && { turnDiff }),
        toolResourceGate: ports.toolResourceGate ?? new ToolResourceGate(),
        intentPolicyMode,
        escalation: ports.escalation,
        elevatedSandbox: ports.elevatedSandbox,
        spiller: ports.spiller,
        ...(attachmentSpiller !== undefined ? { attachmentSpiller } : {}),
        discovery: new ToolDiscovery(),
        retrieval: new Bm25MemoryIndex(),
        gate: new ToolGate({
          intentPolicy: new ToolIntentPolicy(intentPolicyMode),
          onApprovalTimeout: ApprovalSuspendPolicy.enabled(config) ? 'suspend' : 'deny',
          approvals: installed.approvals,
          sandbox: installed.sandbox,
          plan,
          planMode,
          escalation: ports.escalation,
          elevatedSandbox: ports.elevatedSandbox,
          // 监督内核继承：父级把它置于审批/沙箱/计划之前做确定性否决；未透传时子代既不受
          // 确定性否决约束，也不向监督内核上报工具健康信号（safe 模式下的降级依据丢失）。
          supervisor: ports.supervisor,
          rolePolicy: ports.rolePolicy,
          role: ports.role,
          ...(ports.authZenPolicy !== undefined ? { authZenPolicy: ports.authZenPolicy } : {}),
        }),
        native: ports.native,
        longTermMemory: ports.longTermMemory,
        memoryExtractor: undefined,
        supervisor: ports.supervisor,
        ...(ownsStorage ? { dispose: async () => closeStorage() } : {}),
      };
    } catch (error) {
      try {
        closeStorage();
      } catch {
        log.warn('subagent.startup.storage_cleanup_failed');
      }
      throw error;
    }
  }

  private inheritedPolicyOf(ports: SubagentPortsShape): Partial<ResolvedConfig> {
    const { startup } = ports;
    return {
      toolCallTimeoutMs: startup?.toolCallTimeoutMs,
      nativeTokenAccounting: startup?.nativeTokenAccounting,
      approvalSuspend: startup?.approvalSuspend,
      ...ConfigSnapshotComposer.inherited(ports, 'child'),
      ...(ports.authZenPolicy !== undefined ? { authZenEvaluator: ports.authZenPolicy } : {}),
    };
  }
}

/** 组合根单例：纯无状态工厂，运行时装配一次，全局复用。 */
export const subagentRuntimeFactory = new SubagentRuntimeFactory();
