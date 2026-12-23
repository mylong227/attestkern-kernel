import type { RepoMapInjectorPort } from '../../../contracts/ports/context/repoMapInjectorPort.ts';
import type { RetrievalContextPort } from '../../../contracts/ports/context/retrievalContextPort.ts';
import type { BudgetDegradeSignal } from '../../../contracts/ports/model/budgetDegrade/budgetDegradeSignal.ts';
import type { RuntimeFlagsPort } from '../../../contracts/ports/runtime/runtimeFlagsPort.ts';
import type { ToolPort } from '../../../contracts/ports/tool/tool/toolPort.ts';
import type { ToolDiscoveryPort } from '../../../contracts/ports/tool/toolDiscoveryPort.ts';
import type { ResolvedContextPolicy } from '../../../contracts/ports/config/resolvedContextPolicy.ts';
import type { ProjectInstructionsLoaderPort } from '../../../contracts/ports/context/projectInstructionsLoaderPort.ts';
import type { StepSessionDeps } from './stepSessionDeps.ts';
import type { StepBudgetDeps } from './stepBudgetDeps.ts';
import type { MessageCompactor } from './messageCompactor.ts';

/** 构造上下文时可见的工具、检索和指令来源。 */
export interface ContextProjectionDeps extends StepSessionDeps, Omit<StepBudgetDeps, 'compactor'> {
  readonly compactor: MessageCompactor | undefined;
  /** 工具端口（列举 + 执行）。 */
  readonly tools: ToolPort;
  /**
   * 核心运维旋钮的启动期快照（阶段 1 / M1，可选）：由 `AgentStepAssembler` 从
   * `runtime.flags` 注入，供 `StepToolExecutor` / `StepContextBuilder` 共享。
   * 缺省时消费者回退到 `RuntimeFlags.resolve(undefined)`，保持直接构造 deps 的测试夹具零破坏。
   */
  readonly flags: RuntimeFlagsPort | undefined;
  /**
   * 工作区根路径（U2）：非空时每步从当前查询推导 repo-map 上下文注入系统消息。
   * 配合 repoMapEnabled（默认开）使用；env ATTESTKERN_REPO_MAP=0 由装配层置 false 关闭。
   */
  readonly workspaceRoot: string | undefined;
  /**
   * 外置附件根目录（`StoragePort.location`，即 sessions 目录）：相对路径附件按它水合。
   * 缺省时只认绝对路径（旧存档兼容）。
   */
  readonly attachmentRoot: string | undefined;
  /**
   * 预算降级信号端口（P5 自动降档，可选）：非空且 `shouldDegrade` 为真时，本步 repo-map
   * 强制纯 BM25（忽略 embedding）并**收缩载荷大纲档位**（`payloadShape: 'degrade'`，只留
   * Top-1 完整大纲、其余降为路径行），直接压低 token 消耗。缺省 undefined
   * ⇒ 恒不降级，保持既有检索口径（零行为变更）。建模为端口是为守住 `core → adapters` 红线。
   */
  readonly budgetDegrade: BudgetDegradeSignal | undefined;
  /** 工具发现寄存器（#M1）：tool_search 命中后登记，使延迟加载工具后续回合对模型可见。 */
  readonly discovery: ToolDiscoveryPort | undefined;
  /** 旧构造器可显式关闭常驻指令。工作区根或加载器缺失时不注入。 */
  readonly projectInstructionsEnabled: boolean | undefined;
  /** 组合根提供的实例级缓存加载器。 */
  readonly projectInstructionsLoader: ProjectInstructionsLoaderPort | undefined;
  /**
   * repo-map 注入器端口（阶段4-d-3-c，ADR-007 第 2 类）：由装配器经组合根工厂
   * `RepoMapInjectorFactoryPort` 按回合构造（工作区根/引擎/嵌入/降档随构造传入）；
   * 关闭或未装配 = undefined = 不注入（零行为变更）。core 不现场 `new` context 实现类。
   */
  readonly repoMap: RepoMapInjectorPort | undefined;
  /**
   * 检索供给编排（M60，可选）：每步上下文组装时按预算注入会话历史检索片段
   * （推入式，片段并入唯一 system 尾消息）；缺省 undefined = off（零行为变更）。
   */
  readonly retrievalContext: RetrievalContextPort | undefined;
  /**
   * 上下文工程策略（M63，可选）：降档阶梯的声明式面。缺省 undefined = 两级全关
   * （当前行为快照，零行为变更——等价判据钉住）。
   */
  readonly contextPolicy: ResolvedContextPolicy | undefined;
}
