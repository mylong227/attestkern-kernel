import type { OmniHarnessConfig } from './omniHarnessConfig.ts';
import type { ModelPort } from '../model/model.ts';

import type { ApprovalPort } from '../runtime/approval.ts';
import type { SandboxPort } from '../runtime/sandbox.ts';
import type { EventPort } from '../runtime/eventPort.ts';
import type { UserResponder } from '../runtime/userResponder.ts';
import type { TodoPort } from '../runtime/todo.ts';
import type { PlanPort } from '../runtime/plan.ts';
import type { RetrievalPort } from '../retrieval.ts';
import type { EscalationPort } from '../runtime/escalation.ts';
import type { TurnDiffTrackerPort } from '../runtime/turnDiffTracker.ts';
import type { ToolHookRunnerPort } from '../tool/toolHookRunnerPort.ts';
import type { ToolPort } from '../tool/tool.ts';
import type { SpillPort } from '../memory/spill.ts';
import type { ToolResultSpillerPort } from '../context/toolResultSpillerPort.ts';
import type { AttachmentSpillPort } from '../context/attachmentSpillPort.ts';
import type { ToolDiscoveryPort } from '../tool/toolDiscoveryPort.ts';
import type { LongTermMemoryPort } from '../memory/longTermMemory.ts';
import type { RepoMapContextEnginePort } from '../context/repoMapContextEnginePort.ts';
import type { ScratchpadPort } from '../memory/scratchpad.ts';
import type { MemoryExtractorPort } from '../memory/memoryExtractor.ts';
import type { BudgetDegradeSignal } from '../model/budgetDegrade.ts';
import type { LspPort } from '../tool/lsp.ts';
import type { AgentIdentityPort } from '../runtime/agentIdentity.ts';
import type { ToolInputSink } from '../tool/toolInputSink.ts';
import type { EmbeddingPort } from '../model/embedding.ts';
import type { EvolutionController } from '../runtime/evolution.ts';
import type { CRISPRSkillEditorPort } from '../runtime/skillEdit/crisprSkillEditorPort.ts';
import type { CapabilityStack } from './capabilityStack.ts';
import type { PluginStackHandle } from '../plugin/pluginStack.ts';
import type { MediaStack } from '../media/mediaStack.ts';
import type { SkillRegistryPort } from '../skill/skillRegistryPort.ts';
import type { CalibratedAutonomyPort } from '../security/calibrationFeed.ts';
import type { CapFlowPort } from '../security/capflow.ts';

/**
 * 已解析配置契约（端口注入版）。
 *
 * 原 `configFactory.ts` 中的 `ResolvedConfig` 接口在 `--queue` 解耦收尾时外迁到 `ports/config`，
 * 以便 `ports` 层不再隐式耦合 `core`/`adapters` 的具体实现类型。字段类型已统一为端口契约
 * （`TurnDiffTrackerPort` / `ToolHookRunnerPort` / `CostBudgetPort` / 各仿生引擎端口 / `ToolGatePort` 等），
 * 仅保留 `context` / `search` / `skill` / `spark` 等非禁域类型（`ResolvedConfig` 的 `extends`
 * 源 `OmniHarnessConfig` 同样位于 `ports/config`，故无 `ports→config` 反向依赖）。
 */
export interface ResolvedConfig extends OmniHarnessConfig {
  /** 审批端口（#77 计划门禁 / 沙箱联动）。 */
  readonly approvals: ApprovalPort;
  /**
   * 校准放行端口（M45，`calibratedAutonomy.enabled` 时装配）：校准观测 + 放行证据源。
   * 缺省 undefined（off）——执行层据此零开销跳过观测上报。
   */
  readonly calibratedApproval?: CalibratedAutonomyPort | undefined;
  /**
   * 能力数据流防火墙评估器（M100，可选）：装配点**单点构造**的共享实例（含树级能力
   * 台账）——Agent 优先复用它（父/子/孙同实例 = 污点双向传播），不再各自从
   * config.capflow 重建。缺省 undefined = capflow 未配置或旧装配路径（Agent 自建，行为不变）。
   */
  readonly capflowAssessor?: CapFlowPort | undefined;
  /**
   * 继承指令信道原文（M106，可选）：父代经委托边显式携带的 task 原文（subagentRunner
   * 装配时注入）——子代 CFI 的洗白源之一（仅当台账携带 `inherited-untrusted` 时消费，
   * 信任方向：父代合成的指令信道非可信主 voices）。根会话恒 undefined（顶层 user 是
   * 可信主，永不入源——共享台账整树感染也不误伤根上合法转发）。
   */
  readonly capflowInheritedTask?: string | undefined;
  /** 沙箱端口（命令执行隔离）。 */
  readonly sandbox: SandboxPort;
  /** 事件总线端口（跨组件事件广播，如回合级变更事件）。 */
  readonly events: EventPort;
  /** 工具端口（工具集入口）。 */
  readonly tools: ToolPort;
  /** 记忆封包溢出端口（超阈值记忆经此落盘）。 */
  readonly spill: SpillPort;
  /** 工具结果外溢器（#74）：超大输出落后端，只留有界预览。 */
  readonly spiller: ToolResultSpillerPort;
  /**
   * 附件内存外置端口（2026-10-23，可选）：工具结果的大附件在**记录事件前**写盘，
   * 内存事件只留 `path`。仅文件型存储（有 `storage.location`）时构造。
   */
  readonly attachmentSpiller?: AttachmentSpillPort | undefined;
  /** 是否处于计划模式（plan-only，不执行副作用工具）。 */
  readonly planMode: boolean;
  /** Agent 用户响应端口（进度 / 澄清提问推送）。 */
  readonly userResponder: UserResponder;
  /** 待办清单端口。 */
  readonly todo: TodoPort;
  /** 计划端口（多步规划态）。 */
  readonly plan: PlanPort;
  /** 工具发现寄存器（#M1）：tool_search 命中后登记，使延迟加载工具后续回合对模型可见。 */
  readonly discovery: ToolDiscoveryPort;
  /** 检索端口（#M2）：会话历史事件索引供 memory_search 检索，实现跨长对话 recall。 */
  readonly retrieval: RetrievalPort;
  /** 升级审批端口（#G3/G4）：沙箱拒绝时咨询，决定是否提权重试（fail-closed 默认不提权）。 */
  readonly escalation: EscalationPort;
  /** 提权后的复核沙箱（#G3/G4，默认 policy=fail-closed 收紧）：escalate 裁决后以此复核放行，危险命令/工作区外路径仍拦。 */
  readonly elevatedSandbox: SandboxPort;
  /** 回合级变更追踪器（#M5）：关闭时为 undefined，不追踪也不产事件。与 `OmniHarnessConfig.turnDiff`（布尔开关）区分命名，避免类型冲突。 */
  readonly turnDiffTracker?: TurnDiffTrackerPort | undefined;
  /** 工具钩子运行器（#M5）：变更追踪钩子注册于此；无追踪需求时为 undefined。 */
  readonly hooks?: ToolHookRunnerPort | undefined;
  /** 长期记忆端口（#S28）：跨会话持久 fact 存储，默认文件落盘；recall 工具与回合末蒸馏共用。 */
  readonly longTermMemory: LongTermMemoryPort;
  /** repo-map 上下文引擎（P2.2 单例收敛）：组合根唯一构造点，注入 StepRunnerDeps。 */
  readonly repoMapContext: RepoMapContextEnginePort;
  /** 跨重置便签（T3.4）：重置后读回交接物恢复任务。 */
  readonly scratchpad: ScratchpadPort;
  /** 长期记忆蒸馏器（#S28，可选）：模型存在且未关 memoryConsolidate 时构造，回合末自动沉淀；否则 undefined（仅支持显式 remember）。 */
  readonly memoryExtractor?: MemoryExtractorPort | undefined;
  /**
   * 预算降级信号端口（P5 自动降档，可选）：仅当 `costBudget` 存在时桥接构造，供 `core`
   * 消费点（`StepContextBuilder`）在软阈值越过后收敛检索预算。缺省（无预算）为 undefined
   * ⇒ 消费点 `?.shouldDegrade` 恒 false，零行为变更。建模为端口是为守住 `core → adapters` 架构红线。
   */
  readonly budgetDegrade?: BudgetDegradeSignal | undefined;
  /** 自主目标循环最大迭代次数（#S30，默认 10，CLI/工具可覆盖）。 */
  readonly goalMaxIterations: number;
  /** LSP 代码导航端口（#S32，可选）：配置了 lsp 服务器时构造 LspProcessAdapter，否则 undefined（LSP 工具不注册）。 */
  readonly lsp?: LspPort | undefined;
  /** Agent 密码学身份端口（#S33，可选）：配置了 agentIdentity 时构造 Ed25519AgentIdentity，否则 undefined（agent_identity 工具不注册）。 */
  readonly identity?: AgentIdentityPort | undefined;
  /**
   * 独立审查模型（VER-06，可选，2026-10-21）：`OMNI_REVIEW_MODEL` 命中 `modelRouter.entries`
   * 的模型名时，按该 entry 的 adapter 单独构造；缺省 undefined ⇒ 复用主模型（仅上下文独立）。
   */
  readonly reviewerModel?: ModelPort | undefined;
  /** 工具输入实时观察端口（#B3，可选）：模型流式生成的工具参数增量经此推给 UI；由 ConfigFactory 默认 ConsoleLiveView。 */
  readonly live?: ToolInputSink | undefined;
  /** 语义嵌入端口（U3 混合检索，可选）：env OMNI_SEMANTIC_RECALL=1 时由 ConfigFactory 构造并注入本地 ONNX 嵌入适配器；默认 undefined（纯 BM25、零开销）。 */
  readonly embedding?: EmbeddingPort | undefined;
  /** 进化闭环控制器（P1，可选）：注入后 Agent 任务完成后可在 fail-closed 门禁下跑发现→评估→晋升；缺省不启用，零破坏。 */
  readonly evolution?: EvolutionController | undefined;
  /** (P2, I-P2-4/5) 受种技能注册表；同时可注入 Agent 增强技能匹配。 */
  readonly skillRegistry: SkillRegistryPort;
  /** (P2, I-P2-4) CRISPR 精确技能编辑器（对外 SPI：可注入第三方实现）；缺省 undefined。 */
  readonly crispr?: CRISPRSkillEditorPort | undefined;
  /**
   * （Wave B · ADR-0009）统一资产协议切片：`capability.enabled === true` 时由
   * `CapabilityStackAssembler` 装配（类型注册表 + 绞杀者注册表 + 通用评估器）。
   * 缺省 undefined ⇒ L1 层不参与任何既有路径（零行为变更）。
   */
  readonly capabilityStack?: CapabilityStack | undefined;
  /** (M23) 已装配的媒体抽帧栈（`view_image` / `view_media` 的地基；工厂路径恒在）。 */
  readonly mediaStack?: MediaStack | undefined;
  /** (M22) 插件体系切片： 时 undefined（fail-closed）。 */
  readonly pluginStack?: PluginStackHandle | undefined;
}
