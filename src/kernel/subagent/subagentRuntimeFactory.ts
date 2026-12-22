import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { EventPort } from '../../contracts/ports/runtime/eventPort.ts';
import type { ToolPort } from '../../contracts/ports/tool/tool/toolPort.ts';
import type { ModelPort } from '../../contracts/ports/model/model.ts';

import type { StoragePort } from '../../contracts/ports/memory/storage/storagePort.ts';
import { Container } from '../core/container.ts';
import { ServiceKeys } from '../composition/serviceKeys.ts';
import { RuntimeStartupPorts } from '../composition/runtimeStartupPorts.ts';
import { ApprovalSuspendPolicy } from '../core/approvalSuspendPolicy.ts';
import { ToolIntentPolicy } from '../util/toolIntentPolicy.ts';
import { PolicySnapshotBuilder } from '../governance/policySnapshotBuilder.ts';
import { CalibrationUnitsJournal } from '../security/calibrationUnitsJournal.ts';
import { CtaAttestationBuilder } from '../security/ctaAttestationBuilder.ts';
import { ConformalSnapshotIds } from '../security/conformalSnapshotIds.ts';
import { ContextTaintEvaluator } from '../security/contextTaintEvaluator.ts';
import { DelegationChainVerifier } from '../security/delegationChainVerifier.ts';
import { ToolGate } from '../core/toolGate.ts';
import { ToolResourceGate } from '../core/toolResourceGate.ts';

import { ToolDiscovery } from '../search/toolDiscovery.ts';
import { Bm25MemoryIndex } from '../adapters/retrieval/bm25MemoryIndex.ts';
import { SkillRegistry } from '../skill/skillRegistry.ts';
import { sharedRepoMapEnginePool } from '../context/repoMap/repoMapEnginePool.ts';
import { FileScratchpad } from '../adapters/memory/fileScratchpad.ts';
import { MemoryTodo } from '../adapters/todo/memoryTodo.ts';
import { MemoryPlan } from '../adapters/plan/memoryPlan.ts';
import { DefaultUserResponder } from '../adapters/user/defaultUserResponder.ts';
import { JsonlStorage } from '../adapters/storage/jsonlStorage.ts';
import { SessionAttachmentSpiller } from '../adapters/storage/sessionAttachmentSpiller.ts';
import { SqliteStorage } from '../adapters/storage/sqliteStorage.ts';
import { CancellableModel } from './cancellableModel.ts';
import { ConfigSections } from '../../contracts/ports/config/configSections.ts';
import type { ResolvedConfig } from '../../contracts/ports/config/resolvedConfig.ts';
import type { AttestRuntime } from '../../contracts/ports/composition/attestRuntime.ts';
import type { SandboxPort } from '../../contracts/ports/runtime/sandbox/sandboxPort.ts';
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
  /** 构造子代 runtime 视图。 */
  public build(
    ports: SubagentPortsShape,
    tools: ToolPort,
    events: EventPort,
    maxSteps: number,
    signal?: AbortSignal,
    inheritedTask?: string,
  ): AttestRuntime {
    const storage = this.rerootStorage(ports.storage, ports.workspaceRoot);
    // 自建的隔离存储（JSONL/SQLite）由本工厂拥有：运行时 dispose 时关闭句柄；
    // 宿主注入的端口原样透传时**不代关**（共享存储不能被先结束的子代理关掉）。
    const ownsStorage = storage !== ports.storage;
    let storageClosed = false;
    const attachmentSpiller = this.attachmentSpillerFor(storage);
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
    const config: ResolvedConfig = {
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
      ...(ports.longTermMemoryScope !== undefined
        ? { longTermMemoryScope: ports.longTermMemoryScope }
        : {}),
      repoMapContext: sharedRepoMapEnginePool.engine(),
      scratchpad: new FileScratchpad(() => ports.workspaceRoot),
      memoryExtractor: undefined,
      skillRegistry: new SkillRegistry(),
      // 子代系统提示（2026-10-06 第六十一轮）：原先整体缺省 ⇒ 子代 `systemPrompt` 实测为 0 token，
      // 连"自己在什么平台、shell 是 cmd 还是 bash"都不知道，于是按 POSIX 试错并把"命令不存在"
      // 误判成"隔离 shell 不可用"回传主代理。这里只透传组合根给的**运行环境段**（见端口注释）。
      fragments: ports.fragments,
      ...(ports.delegation !== undefined ? { delegation: ports.delegation } : {}),
      ...(ports.delegationSigner !== undefined
        ? { delegationSigner: ports.delegationSigner }
        : {}),
      ...(ports.delegationPrincipal !== undefined
        ? { delegationPrincipal: ports.delegationPrincipal }
        : {}),
      ...(ports.delegationTrust !== undefined
        ? { delegationTrust: ports.delegationTrust }
        : {}),
      ...(ports.delegationRevocations !== undefined
        ? { delegationRevocations: ports.delegationRevocations }
        : {}),
      ...(ports.delegationUsage !== undefined
        ? { delegationUsage: ports.delegationUsage }
        : {}),
      // M100：父级 capflow assessor 共享实例透传（子 observe 感染整树）；缺省未配置。
      ...(ports.capflowAssessor !== undefined ? { capflowAssessor: ports.capflowAssessor } : {}),
      // M106：委托边携带父 task 原文（子代 CFI 洗白源；根会话不入源）。
      ...(inheritedTask !== undefined ? { capflowInheritedTask: inheritedTask } : {}),
    };
    return {
      config: ConfigSections.freeze(config),
      ...RuntimeStartupPorts.assemble(startup, model),
      toolResourceGate: ports.toolResourceGate ?? new ToolResourceGate(),
      intentPolicyMode,
      model,
      tools,
      storage,
      events,
      sandbox,
      approvals: ports.approvals,
      escalation: ports.escalation,
      elevatedSandbox: ports.elevatedSandbox,
      spiller: ports.spiller,
      ...(attachmentSpiller !== undefined ? { attachmentSpiller } : {}),
      discovery: new ToolDiscovery(),
      retrieval: new Bm25MemoryIndex(),
      // 4-d-6-b：四窄端口与主运行时同姿势装配（启用态缺装配 fail-closed）。
      taintEvaluator: new ContextTaintEvaluator(),
      ctaAttestationBuilder: new CtaAttestationBuilder(),
      delegationChain: new DelegationChainVerifier(),
      conformalSnapshotId: new ConformalSnapshotIds(),
      ...this.policyPortsOf(),
      gate: new ToolGate({
        intentPolicy: new ToolIntentPolicy(intentPolicyMode),
        onApprovalTimeout: ApprovalSuspendPolicy.enabled(config) ? 'suspend' : 'deny',
        approvals: ports.approvals,
        sandbox,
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
      container: this.containerOf(ports, tools, events, storage, model, sandbox),
      native: ports.native,
      longTermMemory: ports.longTermMemory,
      memoryExtractor: undefined,
      supervisor: ports.supervisor,
      // P5 自动降档：子代理不继承父运行时降级信号（隔离决策、避免子代误收敛检索预算）；
      // 恒 undefined ⇒ 子代 repo-map 保持既有口径，零行为变更。（诚实边界：降级仅作用于主循环）
      budgetDegrade: undefined,
      // 句柄释放（2026-12-12 CR P1-5）：只关本工厂自建的隔离存储，且幂等（dispose 契约）。
      ...(ownsStorage
        ? {
            dispose: async (): Promise<void> => {
              if (storageClosed) return;
              storageClosed = true;
              storage.close?.();
            },
          }
        : {}),
    };
  }

  private inheritedPolicyOf(ports: SubagentPortsShape): Partial<ResolvedConfig> {
    const { startup } = ports;
    return {
      toolCallTimeoutMs: startup?.toolCallTimeoutMs,
      nativeTokenAccounting: startup?.nativeTokenAccounting,
      approvalSuspend: startup?.approvalSuspend,
      // 审计 / CTA / 效果日志 / 回合预算：必须与父级同姿势。旧实现漏透传，子代作为独立
      // ResolvedConfig 读到的全是 undefined（审计关闭、CTA off、预算脱钩），委派成为降档通道。
      ...(ports.auditRecords !== undefined ? { auditRecords: ports.auditRecords } : {}),
      ...(ports.auditPrincipal !== undefined ? { auditPrincipal: ports.auditPrincipal } : {}),
      ...(ports.ctaMode !== undefined ? { ctaMode: ports.ctaMode } : {}),
      ...(ports.ctaStepUp !== undefined ? { ctaStepUp: ports.ctaStepUp } : {}),
      ...(ports.effectJournal !== undefined ? { effectJournal: ports.effectJournal } : {}),
      ...(ports.turnTokenBudget !== undefined ? { turnTokenBudget: ports.turnTokenBudget } : {}),
      ...(ports.authZenPolicy !== undefined ? { authZenEvaluator: ports.authZenPolicy } : {}),
    };
  }

  /**
   * 策略快照构建 + 校准台账端口（阶段4-d-7）：子代与父运行时同姿势装配，
   * 缺注入会让 Agent 在策略快照/校准路径 fail-closed（4-d-8/4-d-9）。
   */
  private policyPortsOf(): Pick<AttestRuntime, 'policySnapshotBuilder' | 'calibrationUnitsJournal'> {
    return {
      policySnapshotBuilder: { build: (input) => PolicySnapshotBuilder.build(input) },
      calibrationUnitsJournal: new CalibrationUnitsJournal(),
    };
  }

  /**
   * 子代附件外置器：必须落在**子代自己的** sessions 根（ContextAssembler 的 attachmentRoot 同源），
   * 不能复用父 spiller 的 path 前缀，否则模型按 path 水合会找不到文件。
   * @param storage 子代存储端口。
   * @returns 外置器；非 JSONL 或无 location 时为 undefined。
   */

  private attachmentSpillerFor(storage: StoragePort): SessionAttachmentSpiller | undefined {
    if (storage.name !== 'jsonl' || storage.location === undefined) return undefined;
    return new SessionAttachmentSpiller(storage.location);
  }

  /**
   * 把存储根重定位到隔离工作树下 `.attestkern-storage` 子目录，使每个子代存储互不冲突。
   * 内存存储等无路径后端按实例隔离，直接复用；未知后端 fail-closed 原样返回（不静默共享父存储）。
   */
  private rerootStorage(storage: StoragePort, workspaceRoot: string): StoragePort {
    const dir = join(workspaceRoot, '.attestkern-storage');
    mkdirSync(dir, { recursive: true });
    if (storage instanceof JsonlStorage) {
      return new JsonlStorage(dir);
    }
    if (storage instanceof SqliteStorage) {
      // 子代自己的事件库文件名（与会话存储的 `attestkern.db` 不同名，故不并到存储工厂的缺省常量里）。
      return new SqliteStorage(join(dir, 'events.db'));
    }
    return storage;
  }

  /** 子代容器：与父隔离（register 重名即抛错），键名沿用标准 ServiceKeys。 */
  private containerOf(
    ports: SubagentPortsShape,
    tools: ToolPort,
    events: EventPort,
    storage: StoragePort,
    model: ModelPort,
    sandbox: SandboxPort,
  ): Container {
    const container = new Container();
    container.register(ServiceKeys.model, model);
    container.register(ServiceKeys.storage, storage);
    container.register(ServiceKeys.sandbox, sandbox);
    container.register(ServiceKeys.approvals, ports.approvals);
    container.register(ServiceKeys.tools, tools);
    container.register(ServiceKeys.events, events);
    return container;
  }
}

/** 组合根单例：纯无状态工厂，运行时装配一次，全局复用。 */
export const subagentRuntimeFactory = new SubagentRuntimeFactory();
