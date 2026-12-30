import type { ModelPort } from '../model/model.ts';
import type { BudgetSnapshot } from '../model/budgetSnapshot.ts';
import type { ModelUsage } from '../model/modelUsage.ts';
import type { AttachmentSpillPort } from '../context/attachmentSpillPort.ts';
import type { RepoMapContextEnginePort } from '../context/repoMapContextEnginePort.ts';
import type { ToolResultSpillerPort } from '../context/toolResultSpillerPort.ts';
import type { MediaStack } from '../media/mediaStack.ts';
import type { MemoryExtractorPort } from '../memory/memoryExtractor/memoryExtractorPort.ts';
import type { ScratchpadPort } from '../memory/scratchpad/scratchpadPort.ts';
import type { BudgetDegradeSignal } from '../model/budgetDegrade/budgetDegradeSignal.ts';
import type { EmbeddingPort } from '../model/embedding/embeddingPort.ts';
import type { PluginStackHandle } from '../plugin/pluginStack/pluginStackHandle.ts';
import type { AgentIdentityPort } from '../runtime/agentIdentity/agentIdentityPort.ts';
import type { TurnDiffTrackerPort } from '../runtime/turnDiffTracker/turnDiffTrackerPort.ts';
import type { CalibratedAutonomyPort } from '../security/calibrationFeed/calibratedAutonomyPort.ts';
import type { CapFlowPort } from '../security/capflow/capFlowPort.ts';
import type { SkillRegistryPort } from '../skill/skillRegistryPort.ts';
import type { LspPort } from '../tool/lsp/lspPort.ts';
import type { AuthZenPolicyEvaluator } from '../security/authzen/authZenPolicyEvaluator.ts';
import type { ToolDiscoveryPort } from '../tool/toolDiscoveryPort.ts';
import type { ToolHookRunnerPort } from '../tool/toolHookRunnerPort.ts';
import type { CapabilityStack } from './capabilityStack.ts';
import type { RequiredConfig } from "./resolvedConfig/requiredConfig.ts";

/**
 * 已解析配置契约（端口注入版）。
 *
 * 原 `configFactory.ts` 中的 `ResolvedConfig` 接口在 `--queue` 解耦收尾时外迁到 `ports/config`，
 * 以便 `ports` 层不再隐式耦合 `core`/`adapters` 的具体实现类型。字段类型已统一为端口契约
 * （`TurnDiffTrackerPort` / `ToolHookRunnerPort` / `CostBudgetPort` / 各仿生引擎端口 / `ToolGatePort` 等），
 * 仅保留 `context` / `search` / `skill` / `spark` 等非禁域类型（`ResolvedConfig` 的 `extends`
 * 源 `AttestConfig` 同样位于 `ports/config`，故无 `ports→config` 反向依赖）。
 */
export interface ResolvedConfig extends RequiredConfig {
  /** AuthZEN 组合裁决器（由 `authZenPolicy` 装配；缺省 undefined = off）。 */
  readonly authZenEvaluator?: AuthZenPolicyEvaluator | undefined;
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
  /** 工具结果外溢器（#74）：超大输出落后端，只留有界预览。 */
  readonly spiller: ToolResultSpillerPort;
  /**
   * 附件内存外置端口（2026-10-23，可选）：工具结果的大附件在**记录事件前**写盘，
   * 内存事件只留 `path`。仅文件型存储（有 `storage.location`）时构造。
   */
  readonly attachmentSpiller?: AttachmentSpillPort | undefined;
  /** 工具发现寄存器（#M1）：tool_search 命中后登记，使延迟加载工具后续回合对模型可见。 */
  readonly discovery: ToolDiscoveryPort;
  /** 回合级变更追踪器（#M5）：关闭时为 undefined，不追踪也不产事件。与 `AttestConfig.turnDiff`（布尔开关）区分命名，避免类型冲突。 */
  readonly turnDiffTracker?: TurnDiffTrackerPort | undefined;
  /** 工具钩子运行器（#M5）：变更追踪钩子注册于此；无追踪需求时为 undefined。 */
  readonly hooks?: ToolHookRunnerPort | undefined;
  /** repo-map 上下文引擎由组合根创建，供代码图注入和工具写入后的缓存失效共用。 */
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
  readonly budgetDegrade?: (BudgetDegradeSignal & {
    /** 仅可信宿主按原尝试核对迟到用量。核心消费者只接收 BudgetDegradeSignal。 */
    readonly billing?: {
      readonly snapshot: () => BudgetSnapshot;
      readonly reconcileUsage: (attemptId: string, usage: ModelUsage, billedUsd?: number) => boolean;
    } | undefined;
  }) | undefined;
  /** LSP 代码导航端口（#S32，可选）：配置了 lsp 服务器时构造 LspProcessAdapter，否则 undefined（LSP 工具不注册）。 */
  readonly lsp?: LspPort | undefined;
  /** Agent 密码学身份端口（#S33，可选）：配置了 agentIdentity 时构造 Ed25519AgentIdentity，否则 undefined（agent_identity 工具不注册）。 */
  readonly identity?: AgentIdentityPort | undefined;
  /**
   * 独立审查模型（VER-06，可选，2026-10-21）：`ATTESTKERN_REVIEW_MODEL` 命中 `modelRouter.entries`
   * 的模型名时，按该 entry 的 adapter 单独构造；缺省 undefined ⇒ 复用主模型（仅上下文独立）。
   */
  readonly reviewerModel?: ModelPort | undefined;
  /** 语义嵌入端口（U3 混合检索，可选）：env ATTESTKERN_SEMANTIC_RECALL=1 时由 ConfigFactory 构造并注入本地 ONNX 嵌入适配器；默认 undefined（纯 BM25、零开销）。 */
  readonly embedding?: EmbeddingPort | undefined;
  /** (P2, I-P2-4/5) 受种技能注册表；同时可注入 Agent 增强技能匹配。 */
  readonly skillRegistry: SkillRegistryPort;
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
