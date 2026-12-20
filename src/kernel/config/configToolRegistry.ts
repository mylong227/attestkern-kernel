import type { LongTermMemoryPort } from '../../contracts/ports/memory/longTermMemory/longTermMemoryPort.ts';
import type { ScratchpadPort } from '../../contracts/ports/memory/scratchpad/scratchpadPort.ts';
import type { RetrievalPort } from '../../contracts/ports/retrieval/retrievalPort.ts';
import type { ToolDiscoveryPort } from '../../contracts/ports/tool/toolDiscoveryPort.ts';
import { KernelEnv } from './kernelEnv.ts';
import { CostBudget } from '../adapters/model/costBudget.ts';
import { BrowserActTool } from '../adapters/tool/browser/browserActTool.ts';
import { BrowserScreenshotTool } from '../adapters/tool/browser/browserScreenshotTool.ts';
import { ApplyPatchTool } from '../adapters/tool/fs/applyPatchTool.ts';
import { EditFileTool } from '../adapters/tool/fs/editFileTool.ts';
import { GlobTool } from '../adapters/tool/fs/globTool.ts';
import { GrepTool } from '../adapters/tool/fs/grepTool.ts';
import { ListDirTool } from '../adapters/tool/fs/listDirTool.ts';
import { ReadFileTool } from '../adapters/tool/fs/readFileTool.ts';
import { WorkspaceFileCoordinator } from '../adapters/tool/fs/workspaceFileCoordinator.ts';
import { WriteFileTool } from '../adapters/tool/fs/writeFileTool.ts';
import { CheckpointTool } from '../adapters/tool/git/checkpointTool.ts';
import { SandboxCommandWrapper } from '../adapters/sandbox/sandboxCommandWrapper.ts';
import { RecallTool } from '../adapters/tool/memory/recallTool.ts';
import { RememberTool } from '../adapters/tool/memory/rememberTool.ts';
import { MemoryDirectoryTool } from '../adapters/tool/memory/memoryDirectoryTool.ts';
import { MemorySearchTool } from '../adapters/tool/memory/memorySearchTool.ts';
import { ScratchpadTool } from '../adapters/tool/memory/scratchpadTool.ts';
import { BudgetStatusTool } from '../adapters/tool/meta/budgetStatusTool.ts';
import { SketchWriteTool } from '../adapters/tool/meta/sketchWriteTool.ts';
import { SpillReadTool } from '../adapters/tool/meta/spillReadTool.ts';
import { ToolSearchTool } from '../adapters/tool/meta/toolSearchTool.ts';
import { AskUserTool } from '../adapters/tool/plan/askUserTool.ts';
import { PlanPresentTool } from '../adapters/tool/plan/planPresentTool.ts';
import { PlanReadTool } from '../adapters/tool/plan/planReadTool.ts';
import { PlanWriteTool } from '../adapters/tool/plan/planWriteTool.ts';
import { TodoReadTool } from '../adapters/tool/plan/todoReadTool.ts';
import { TodoWriteTool } from '../adapters/tool/plan/todoWriteTool.ts';
import { RegistryToolPort } from '../adapters/tool/registryToolPort.ts';
import { BackgroundJobRegistry } from '../adapters/tool/shell/backgroundJobRegistry.ts';
import { ShellCommandPolicy } from '../adapters/tool/shell/shellCommandPolicy.ts';
import { ShellInteractiveTool } from '../adapters/tool/shell/shellInteractiveTool.ts';
import { ShellJobTool } from '../adapters/tool/shell/shellJobTool.ts';
import { ShellTool } from '../adapters/tool/shell/shellTool.ts';
import { ReviewDiffTool } from '../adapters/tool/verify/reviewDiffTool.ts';
import { WebFetchTool } from '../adapters/tool/web/webFetchTool.ts';
import { WebSearchProviders } from '../adapters/tool/web/webSearchProviders/webSearchProviders.ts';
import { GitWorkspaceSnapshot } from '../adapters/workspace/gitWorkspaceSnapshot.ts';
import { CheckpointManager } from '../core/checkpointManager.ts';
import { eventFactory } from '../core/eventFactory.ts';
import { RuntimeFlags } from '../core/runtimeFlags.ts';
import { ToolIndex } from '../search/toolIndex.ts';
import { FairSessionScheduler } from '../util/concurrency/fairSessionScheduler.ts';
import { runtimeLimits } from '../util/runtimeLimits.ts';
// web_search 仅当通过 extraTools 注入 search 实现时才注册，默认不暴露未配置的搜索工具，避免模型反复调用导致批量失败。
import type { SubagentPortSeed } from '../../contracts/ports/config/subagentPortSeed.ts';
import type { DecisionEngine } from '../../contracts/ports/decision/decisionEngine/decisionEngine.ts';
import type { DecisionTracePort } from '../../contracts/ports/decision/decisionTrace/decisionTracePort.ts';
import type { AgentIdentityPort } from '../../contracts/ports/runtime/agentIdentity/agentIdentityPort.ts';
import type { PlanPort } from '../../contracts/ports/runtime/plan/planPort.ts';
import type { TestCommandRunner } from '../../contracts/ports/runtime/testCommandRunner.ts';
import type { TodoPort } from '../../contracts/ports/runtime/todo/todoPort.ts';
import type { UserResponder } from '../../contracts/ports/runtime/userResponder/userResponder.ts';
import type { ExtraTool } from '../../contracts/ports/tool/extraTool.ts';
import type { LspPort } from '../../contracts/ports/tool/lsp/lspPort.ts';
import type { ToolPort } from '../../contracts/ports/tool/tool/toolPort.ts';
import type { WorkerRegistryPort } from '../../contracts/ports/worker/workerRegistryPort.ts';
import { FailureReflectionStore } from '../adapters/memory/failureReflectionStore.ts';
import { ProcessRewardStore } from '../adapters/memory/processRewardStore.ts';
import { WorkflowMemoryStore } from '../adapters/memory/workflowMemoryStore.ts';
import { CodeExecutorTool } from '../adapters/tool/code/codeExecutorTool.ts';
import { PatchCandidatesTool } from '../adapters/tool/fs/patchCandidatesTool.ts';
import { LspCodeActionTool } from '../adapters/tool/lsp/lspCodeActionTool.ts';
import { LspDiagnosticsTool } from '../adapters/tool/lsp/lspDiagnosticsTool.ts';
import { LspDocumentSymbolsTool } from '../adapters/tool/lsp/lspDocumentSymbolsTool.ts';
import { LspFindReferencesTool } from '../adapters/tool/lsp/lspFindReferencesTool.ts';
import { LspGoToDefinitionTool } from '../adapters/tool/lsp/lspGoToDefinitionTool.ts';
import { LspHoverTool } from '../adapters/tool/lsp/lspHoverTool.ts';
import { LspStatusTool } from '../adapters/tool/lsp/lspStatusTool.ts';
import { LspWorkspaceSymbolsTool } from '../adapters/tool/lsp/lspWorkspaceSymbolsTool.ts';
import { ViewImageTool } from '../adapters/tool/media/viewImageTool.ts';
import { ViewMediaTool } from '../adapters/tool/media/viewMediaTool.ts';
import { WorkflowMemoryTool } from '../adapters/tool/memory/workflowMemoryTool.ts';
import { AgentIdentityTool } from '../adapters/tool/meta/agentIdentityTool.ts';
import { PolicyEvalTool } from '../adapters/tool/meta/policyEvalTool.ts';
import { MutationTargets } from '../adapters/tool/verify/mutationTargets.ts';
import { PostWriteDiagnosticsPort } from '../adapters/tool/verify/postWriteDiagnosticsPort.ts';
import { SelfVerifyingToolPort } from '../adapters/tool/verify/selfVerifyingToolPort.ts';
import { SelfVerifyPolicy } from '../adapters/tool/verify/selfVerifyPolicy.ts';
import { ShellTestCommandRunner } from '../adapters/tool/verify/shellTestCommandRunner.ts';
import { DelegateTool } from '../adapters/tool/workflow/delegateTool.ts';
import { RunGoalTool } from '../adapters/tool/workflow/runGoalTool.ts';
import { RunPlanTool } from '../adapters/tool/workflow/runPlanTool.ts';
import { RunWorkflowTool } from '../adapters/tool/workflow/runWorkflowTool.ts';
import { SubagentTool } from '../adapters/tool/workflow/subagentTool.ts';
import { SelfChecklist } from '../core/selfChecklist.ts';
import { ToolGate } from '../core/toolGate.ts';
import { SubagentOrchestrator } from '../subagent/subagentOrchestrator.ts';
import { DEFAULT_SUBAGENT_MAX_STEPS } from '../subagent/subagentTypes.ts';
import { SimpleWorker } from '../worker/simpleWorker.ts';
import { WorkerOrchestrator } from '../worker/workerOrchestrator.ts';
import { WorkerRegistry } from '../worker/workerRegistry.ts';
import { AgentFactory } from './agentFactory.ts';
import type { DefaultToolsResult } from "./configToolRegistry/defaultToolsResult.ts";

/**
 * ConfigToolRegistry — 宿主类：收拢本模块原顶层内部函数（C7 顶层函数收敛），提供统一命名空间。
 */
export class ConfigToolRegistry {
  /**
   * run_code 内部 call() 的门禁：与 StepRunner 共用同一套计划/监督/提权语义。
   * @param seed 端口种子（已含 plan / supervisor / escalation / elevatedSandbox）
   * @returns 内层门禁
   */
  private static codeExecutorGate(seed: SubagentPortSeed): ToolGate {
    return new ToolGate({
      approvals: seed.approvals,
      sandbox: seed.sandbox,
      plan: seed.plan,
      planMode: seed.planMode ?? false,
      escalation: seed.escalation,
      elevatedSandbox: seed.elevatedSandbox,
      supervisor: seed.supervisor,
      rolePolicy: seed.rolePolicy,
      role: seed.role,
      ...(seed.authZenPolicy !== undefined ? { authZenPolicy: seed.authZenPolicy } : {}),
    });
  }

  /**
   * `delegate` 只在**真有 worker** 时注册（2026-09-26 审计 F1）：默认配置下它由演示桩
   * `SimpleWorker` 支撑，而桩恒返回 `ok:true` + 固定文案 ⇒ 模型拿到的是**伪造的委派成功**，
   * 据此继续往下做，结论全建立在假事实上。「工具不存在」远好过「工具撒谎」：没有 worker 时
   * 模型会改用 subagent / run_workflow（这两条是真实执行路径）。
   * @param registry 工具注册表
   * @param workers worker 注册表；缺省时不注册 delegate
   * @returns 无返回值
   */
  private static registerWorkerDelegate(
    registry: RegistryToolPort,
    workers: WorkerRegistryPort | undefined,
  ): void {
    if (workers === undefined) return;
    const delegator = new DelegateTool(new WorkerOrchestrator(workers));
    registry.register(delegator.definition, (call, ctx) => delegator.handle(call, ctx));
  }

  /**
   * 注册内置 FS / 执行 / 代理工具（shell / shell_job / read / write / edit / list / patch / grep / glob / web_fetch / view_image / code / delegate / spill_read）。
   * @param {RegistryToolPort} registry - registry
   * @param {SubagentPortSeed} seed - seed
   * @param {WorkerRegistry | undefined} workers - workers
   * @param {{ readonly todo: TodoPort; readonly plan: PlanPort; readonly userResponder: UserResponder; readonly planMode: boolean; }} planning - planning
   * @returns {void} - result
   */
  public static registerCoreTools(
    registry: RegistryToolPort,
    seed: SubagentPortSeed,
    workers: WorkerRegistryPort | undefined,
    _planning: {
      readonly todo: TodoPort;
      readonly plan: PlanPort;
      readonly userResponder: UserResponder;
      readonly planMode: boolean;
    },
  ): void {
    // P2-⑫ 后台作业：shell 与 shell_job 必须共用同一注册表，否则二者看不到彼此的作业。
    const jobs = new BackgroundJobRegistry(seed.workspaceRoot);
    // 文件/命令工具族的装配（账本、跨会话文件协调器、shell 公平闸门）收在单一 helper 里：
    // 这组工具的并发语义必须**共享同一批实例**，散在 registerCoreTools 里最容易漏掉其中一条。
    const { shell, interactiveShell, reader, writer, editor, lister, patcher, grepper, globber } =
      ConfigToolRegistry.buildWorkspaceTools(seed, jobs);
    // P2-⑬：web_fetch 自带实现（零密钥，故可默认注册）；view_image 走工具结果附件通道；
    // browser_screenshot 把「看一眼自己做的页面」补上（纯 TS CDP，headless Chrome/Edge）。
    // 工具级限额（2026-10-30 数据化）：`limits.tools` 经种子下发，在配置层**解析一次**再交给工具，
    // 避免每个工具各自读环境变量（env 只应在一处解释）。
        // M23：组合根解析的 SSRF 策略表随种子注入（未配置 = undefined ⇒ 内置默认档不变）。
    const fetcher = new WebFetchTool({ limits: runtimeLimits.resolve(seed.limits).tools, ssrf: seed.ssrf });
    const searchTool = WebSearchProviders.fromEnv();
    // 浏览器限额（2026-10-30 数据化）：`limits.browser` 在配置层解析一次，两个浏览器工具共用。
    const browserLimits = runtimeLimits.resolve(seed.limits).browser;
    const screenshotTool = new BrowserScreenshotTool(seed.workspaceRoot, {
      limits: browserLimits,
      ...(seed.ssrf !== undefined ? { ssrf: seed.ssrf } : {}),
    });
    const browserActTool = new BrowserActTool({
      limits: browserLimits,
      ...(seed.ssrf !== undefined ? { ssrf: seed.ssrf } : {}),
    });
    const jobTool = new ShellJobTool(jobs);
    const coder = new CodeExecutorTool({
      gate: ConfigToolRegistry.codeExecutorGate(seed),
      tools: registry,
    });
    ConfigToolRegistry.registerWorkerDelegate(registry, workers);
    const spillReader = new SpillReadTool(seed.spill);
    // 绘图（草图）：把 Mermaid / SVG / 文本草图落成 .attestkern/sketches/ 下的文件，
    // 与 UI 的「+ → 绘图」入口配套——入口负责把模型切到「先画后写」的回合指令，本工具负责产物落地。
    const sketcher = new SketchWriteTool(seed.workspaceRoot);
    registry.register(shell.definition, (call, ctx) => shell.handle(call, ctx));
    registry.register(interactiveShell.definition, (call, ctx) =>
      interactiveShell.handle(call, ctx),
    );
    registry.register(reader.definition, (call, ctx) => reader.handle(call, ctx));
    registry.register(writer.definition, (call, ctx) => writer.handle(call, ctx));
    registry.register(editor.definition, (call, ctx) => editor.handle(call, ctx));
    registry.register(lister.definition, (call, ctx) => lister.handle(call, ctx));
    registry.register(patcher.definition, (call, ctx) => patcher.handle(call, ctx));
    registry.register(grepper.definition, (call, ctx) => grepper.handle(call, ctx));
    registry.register(globber.definition, (call, ctx) => globber.handle(call, ctx));
    registry.register(fetcher.definition, (call, ctx) => fetcher.handle(call, ctx));
    if (searchTool !== undefined) {
      registry.register(searchTool.definition, (call, ctx) => searchTool.handle(call, ctx));
    }
    registry.register(screenshotTool.definition, (call, ctx) => screenshotTool.handle(call, ctx));
    registry.register(browserActTool.definition, (call, ctx) => browserActTool.handle(call, ctx));
    registry.register(jobTool.definition, (call, ctx) => jobTool.handle(call, ctx));
    registry.register(coder.definition, (call, ctx) => coder.handle(call, ctx));
    registry.register(spillReader.definition, (call, ctx) => spillReader.handle(call, ctx));
    registry.register(sketcher.definition, (call, ctx) => sketcher.handle(call, ctx));
  }

  /**
   * 装配文件 / shell 工具族（共享账本、文件协调器与 shell 公平闸门）。
   *
   * @param seed 子智能体端口种子（工作区根、沙箱包装等）。
   * @param jobs 后台作业注册表（shell 与 shell_job 共享）。
   * @returns 已构造好的工具实例（由调用方注册进 registry）。
   */
  private static buildWorkspaceTools(
    seed: SubagentPortSeed,
    jobs: BackgroundJobRegistry,
  ): {
    readonly shell: ShellTool;
    readonly interactiveShell: ShellInteractiveTool;
    readonly reader: ReadFileTool;
    readonly writer: WriteFileTool;
    readonly editor: EditFileTool;
    readonly lister: ListDirTool;
    readonly patcher: ApplyPatchTool;
    readonly grepper: GrepTool;
    readonly globber: GlobTool;
  } {
    // A3：shell 命令策略在**组合根**显式装配（不在工具内部自建），模式默认 audit
    // （解析 + 记录，零行为变更），`ATTESTKERN_SHELL_POLICY=enforce` 或后续 A2 权限档驱动为强制拒绝。
    // S1 内容账本：读记本会话基线、写前比对——读写工具必须共用**同一实例**才有意义。
    // 2026-10-25：账本挂在工作区级 `WorkspaceFileCoordinator` 上，跨 Runtime 重建/跨会话共享，
    // 否则 `config.update` 触发 Agent 重建后账本清空，陈旧读保护会静默失效。
    const coordinator = WorkspaceFileCoordinator.of(seed.workspaceRoot);
    const ledger = coordinator.ledger;
    // 多会话并发闸门：总量有界（默认 8 个前台 shell）+ 会话公平（不是 FIFO，避免一个会话
    // 塞满队列让另一个会话的命令长时间拿不到槽位）。2026-10-30 数据化：**配置段 > env > 数据默认值**；
    // env 仍走 `RuntimeFlags.intEnv`（写错忽略并回落），配置段则已在加载期严格校验。
    const shellDefaults = runtimeLimits.defaults().tools;
    const shellConfigured = seed.limits?.tools;
    const shellGovernor = FairSessionScheduler.shared(`shell:${coordinator.root}`, {
      limit:
        shellConfigured?.shellConcurrency ??
        RuntimeFlags.intEnv('ATTESTKERN_SHELL_CONCURRENCY', shellDefaults.shellConcurrency, 1, KernelEnv.current()),
      maxQueuePerSession:
        shellConfigured?.shellQueuePerSession ??
        RuntimeFlags.intEnv('ATTESTKERN_SHELL_QUEUE_PER_SESSION', shellDefaults.shellQueuePerSession, 1, KernelEnv.current()),
      maxQueueTotal:
        shellConfigured?.shellQueueTotal ??
        RuntimeFlags.intEnv('ATTESTKERN_SHELL_QUEUE_TOTAL', shellDefaults.shellQueueTotal, 1, KernelEnv.current()),
    });
    // 工具族共用同一策略实例：shell / shell_interactive 的裁决口径不漂移。
    const shellPolicy = new ShellCommandPolicy();
    // OS 级 profile（bwrap/unshare）自带命令包装；策略档没有该方法，保持原样执行。
    // 2026-12-12 CR R4/p09-1：**晚绑定**到调用期根——子代理复用同一个 shell 工具实例，
    // 但它的 `context.workspaceRoot` 是隔离工作树；装配期绑定会把子代写入按父根沙箱裁决。
    const commandWrapper =
      seed.sandbox.wrapCommand === undefined
        ? undefined
        : new SandboxCommandWrapper(seed.sandbox, seed.workspaceRoot);
    const wrapperOptions =
      commandWrapper === undefined
        ? {}
        : {
            commandWrapper: (command: string, cwd: string): string =>
              commandWrapper.wrap(command, cwd),
            commandWrapperRelease: (wrapped: string): void => commandWrapper.release(wrapped),
          };
    const shell = new ShellTool({
      policy: shellPolicy,
      jobs,
      ledger,
      governor: shellGovernor,
      // R2 proxy 档：组合根启动代理后回填端口（>0 时子进程注入 HTTPS_PROXY）。
      ...(seed.egressProxyPort !== undefined
        ? { egressProxyPort: seed.egressProxyPort }
        : {}),
      ...wrapperOptions,
    });
    // 交互式 / 持久 PTY：TTY 环境下把终端交给命令（`stdio: 'inherit'`），非 TTY 一律 fail-closed
    // 并给出可执行原因——补齐「TUI 类命令拿不到真终端」这条腿（2026-09-19 全量收口）。
    // 2026-11-08：OS 沙箱包装同样注入交互式支路（此前只有 `shell` 包装，交互式裸跑）。
    const interactiveShell = new ShellInteractiveTool({
      policy: shellPolicy,
      // R2 proxy 档：与前台 shell 同一端口来源（两条执行路径行为不漂移）。
      ...(seed.egressProxyPort !== undefined
        ? { egressProxyPort: seed.egressProxyPort }
        : {}),
      ...wrapperOptions,
    });
    const reader = new ReadFileTool(ledger, seed.workspaceRoot);
    const writer = new WriteFileTool(seed.workspaceRoot, ledger);
    // 内容替换编辑（P0，2026-09-19）：模型不必给行号即可改代码；与 write_file/apply_patch 并列。
    const editor = new EditFileTool(seed.workspaceRoot, ledger);
    const lister = new ListDirTool(seed.workspaceRoot);
    const patcher = new ApplyPatchTool(seed.workspaceRoot, ledger);
    // 编码检索（P0，2026-09-19）：按内容 grep / 按路径 glob，补齐「查问题」这条腿（原只能靠 shell 手写 grep）。
    const grepper = new GrepTool(seed.workspaceRoot);
    const globber = new GlobTool(seed.workspaceRoot);
    return { shell, interactiveShell, reader, writer, editor, lister, patcher, grepper, globber };
  }

  /**
   * 注册自主智能体 / 检索工具（subagent / run_goal / run_workflow / todo / ask_user / plan* / tool_search / memory_search）。
   * @param {RegistryToolPort} registry - registry
   * @param {SubagentPortSeed} seed - seed
   * @param {{ readonly todo: TodoPort; readonly plan: PlanPort; readonly userResponder: UserResponder; readonly planMode: boolean; }} planning - planning
   * @param discovery discovery - discovery
   * @param {RetrievalPort} retrieval - retrieval
   * @param childTools 子代工具视图的内层端口（2026-12-12 CR R3-U6：传**已装饰**端口，
   *   使子代理的写源码调用同样经过自验证/写后诊断；装饰器按 ctx 根在调用期生效）
   * @returns {ToolIndex} tool_search 背后的工具索引（调用方在 extraTools 注册完后须 reindex，
   *   否则经 --tool-files / extraTools 注入的自定义工具永远不出现在检索结果里——2026-10-03 修，审计 T6）
   */
  public static registerAgentTools(
    registry: RegistryToolPort,
    seed: SubagentPortSeed,
    planning: {
      readonly todo: TodoPort;
      readonly plan: PlanPort;
      readonly userResponder: UserResponder;
      readonly planMode: boolean;
    },
    discovery: ToolDiscoveryPort,
    retrieval: RetrievalPort,
    childTools: ToolPort = registry,
  ): ToolIndex {
    const { subagent: subagentOptions, tree, ...ports } = seed;
    // 三条子代路径（subagent / run_goal / run_workflow）共用同一份子代步数预算：
    // 此前 run_goal / run_workflow 直接读 `ports.maxSteps`（主会话步数），`--subagent-max-steps`
    // 只对 subagent 生效——同一个旋钮三条路两种口径，等于声明支持却半程失效。
    // 缺省口径与 SubagentOrchestrator 完全一致（DEFAULT_SUBAGENT_MAX_STEPS），避免「不传配置」
    // 时三条路又各自为政。
    const childPorts = {
      ...ports,
      tools: childTools,
      maxSteps: subagentOptions.maxSteps ?? DEFAULT_SUBAGENT_MAX_STEPS,
    };
    const spawner = new SubagentTool(new SubagentOrchestrator(childPorts, subagentOptions, tree));
    // #S30 自主目标循环：run_goal 派生进程内目标循环完成子目标（复用主循环 + 达成度判定）。
    // 经 AgentFactory（组合根注入）取得 Agent，避免 runGoalTool 直接依赖 core。
    const goalRunner = new RunGoalTool(
      childPorts,
      { maxIterations: seed.goalMaxIterations },
      new AgentFactory(),
    );
    // #S31 工作流 DAG：run_workflow 派生进程内多步依赖编排（拓扑分层 + 并发闸门 + 失败传播）。
    const workflowRunner = new RunWorkflowTool(childPorts);
    const planRunner = new RunPlanTool(childPorts, planning.todo, seed.events, eventFactory);
    // #77 计划/待办/提问协作态工具。
    const todoWriter = new TodoWriteTool(planning.todo, seed.events, eventFactory);
    const todoReader = new TodoReadTool(planning.todo);
    const asker = new AskUserTool(planning.userResponder, seed.events, eventFactory);
    const planWriter = new PlanWriteTool(planning.plan, seed.events, eventFactory);
    const planPresenter = new PlanPresentTool(
      planning.plan,
      planning.userResponder,
      seed.events,
      eventFactory,
    );
    const planReader = new PlanReadTool(planning.plan);
    // VER-01：独立审查者只吃 diff/目标/测试，不读父会话历史。
    const reviewer = new ReviewDiffTool(seed.model);
    registry.register(spawner.definition, (call, ctx) => spawner.handle(call, ctx));
    registry.register(goalRunner.definition, (call, ctx) => goalRunner.handle(call, ctx));
    registry.register(workflowRunner.definition, (call, ctx) => workflowRunner.handle(call, ctx));
    registry.register(planRunner.definition, (call, ctx) => planRunner.handle(call, ctx));
    registry.register(todoWriter.definition, (call, ctx) => todoWriter.handle(call, ctx));
    registry.register(todoReader.definition, (call, ctx) => todoReader.handle(call, ctx));
    registry.register(asker.definition, (call, ctx) => asker.handle(call, ctx));
    registry.register(planWriter.definition, (call, ctx) => planWriter.handle(call, ctx));
    registry.register(planPresenter.definition, (call, ctx) => planPresenter.handle(call, ctx));
    registry.register(planReader.definition, (call, ctx) => planReader.handle(call, ctx));
    registry.register(reviewer.definition, (call, ctx) => reviewer.handle(call, ctx));
    // #M1 工具语义检索：对全量工具建 BM25 索引，注册 tool_search；命中经 discovery 装载。
    const toolIndex = new ToolIndex(registry.list());
    const searchTool = new ToolSearchTool(toolIndex, discovery, () => registry.list());
    registry.register(searchTool.definition, (call, ctx) => searchTool.handle(call, ctx));
    // #M2 会话检索：memory_search 对会话历史事件做 BM25 检索（事件由记录器索引进 retrieval）。
    const memoryTool = new MemorySearchTool(retrieval, seed.storage);
    registry.register(memoryTool.definition, (call, ctx) => memoryTool.handle(call, ctx));
    return toolIndex;
  }

  /**
   * 注册条件型工具（长期记忆 / 成本预算 / LSP / 身份 / 安全策略 / 检查点），仅当对应端口存在时注册。
   * @param {RegistryToolPort} registry - registry
   * @param {SubagentPortSeed} seed - seed
   * @param {LongTermMemoryPort | undefined} longTerm - longTerm
   * @param {CostBudget | undefined} costBudget - costBudget
   * @param {LspPort | undefined} lsp - lsp
   * @param {AgentIdentityPort | undefined} identity - identity
   * @returns {void} - result
   */
  public static registerAuxiliaryTools(
    registry: RegistryToolPort,
    seed: SubagentPortSeed,
    longTerm: LongTermMemoryPort | undefined,
    scratchpad: ScratchpadPort,
    costBudget: CostBudget | undefined,
    lsp: LspPort | undefined,
    identity: AgentIdentityPort | undefined,
  ): void {
    // #S28 长期记忆：remember/recall 跨会话持久 fact 读写（仅当长期记忆端口存在）。
    if (longTerm !== undefined) {
      const rememberTool = new RememberTool(longTerm, seed.longTermMemoryScope);
      const recallTool = new RecallTool(longTerm, seed.longTermMemoryScope);
      registry.register(rememberTool.definition, (call, ctx) => rememberTool.handle(call, ctx));
      registry.register(recallTool.definition, (call, ctx) => recallTool.handle(call, ctx));
    }
    // R3 `/memories` 目录式记忆（Anthropic memory tool 兼容六命令）：恒注册——
    // 目录按需惰性创建，无需可选项；写类动作走 ToolGate 审批/审计。
    {
      const memoryTool = new MemoryDirectoryTool(seed.workspaceRoot);
      registry.register(memoryTool.definition, (call, context) => memoryTool.handle(call, context));
    }
    // T3.4 工作便签（2026-11-01 接线收口）：write/read/clear 跨上下文重置的交接物——
    // 存储与配置接线此前均在，唯独没有模型入口；恒注册（FileScratchpad fail-soft，不依赖可选项）。
    {
      const scratchpadTool = new ScratchpadTool(scratchpad);
      registry.register(scratchpadTool.definition, (call) => scratchpadTool.handle(call));
    }
    // #S29 成本预算：budget_status 让模型随时自查花费/剩余/是否已熔断（仅当配置了硬预算）。
    if (costBudget !== undefined) {
      const budgetTool = new BudgetStatusTool(costBudget);
      registry.register(budgetTool.definition, (call, ctx) => budgetTool.handle(call, ctx));
    }
    // M22 媒体抽帧：view_image / view_media——栈恒装配（GIF 路径零外部依赖），故媒体工具恒注册；
    // 种子无媒体栈（手工装配路径）时按「工具不在清单里」处理，主循环零侵入。
    if (seed.media !== undefined) {
      const viewImageTool = new ViewImageTool(seed.workspaceRoot);
      const viewMediaTool = new ViewMediaTool({
        workspaceRoot: seed.workspaceRoot,
        extractor: seed.media.extractor,
        options: seed.media.options,
      });
      registry.register(viewImageTool.definition, (call, ctx) => viewImageTool.handle(call, ctx));
      registry.register(viewMediaTool.definition, (call, ctx) => viewMediaTool.handle(call, ctx));
    }
    // #S32 LSP 代码导航：go_to_definition / find_references / hover / status（仅当配置了语言服务器端口时注册，主循环零侵入）。
    if (lsp !== undefined) {
      const defTool = new LspGoToDefinitionTool(lsp);
      const refTool = new LspFindReferencesTool(lsp);
      const hoverTool = new LspHoverTool(lsp);
      const statusTool = new LspStatusTool(lsp);
      registry.register(defTool.definition, (call, ctx) => defTool.handle(call, ctx));
      registry.register(refTool.definition, (call, ctx) => refTool.handle(call, ctx));
      registry.register(hoverTool.definition, (call, ctx) => hoverTool.handle(call, ctx));
      registry.register(statusTool.definition, (call, ctx) => statusTool.handle(call, ctx));
      // 诊断：仅在适配器真的实现了 `diagnostics` 时才注册——避免暴露一个必然失败的死工具
      // （「声明了但跑不通」比「没有这个工具」更伤模型，它会反复重试）。
      if (lsp.diagnostics !== undefined) {
        const diagnosticsTool = new LspDiagnosticsTool(lsp);
        registry.register(diagnosticsTool.definition, (call, ctx) =>
          diagnosticsTool.handle(call, ctx),
        );
      }
      // 符号目录 / 代码操作：同样按**能力**而非「端口存在」放行（理由同上）。
      if (lsp.symbols !== undefined) {
        const symbolsTool = new LspDocumentSymbolsTool(lsp);
        registry.register(symbolsTool.definition, (call, ctx) => symbolsTool.handle(call, ctx));
      }
      if (lsp.codeActions !== undefined) {
        const codeActionTool = new LspCodeActionTool(lsp);
        registry.register(codeActionTool.definition, (call, ctx) =>
          codeActionTool.handle(call, ctx),
        );
      }
      // 全局符号搜索：同样按**能力**而非「端口存在」放行——只实现导航的适配器拿到它只会白跑一次。
      if (lsp.workspaceSymbols !== undefined) {
        const workspaceSymbolsTool = new LspWorkspaceSymbolsTool(lsp);
        registry.register(workspaceSymbolsTool.definition, (call, ctx) =>
          workspaceSymbolsTool.handle(call, ctx),
        );
      }
    }
    if (identity !== undefined) {
      const idTool = new AgentIdentityTool(identity);
      registry.register(idTool.definition, (call, ctx) => idTool.handle(call, ctx));
    }
    // #S34 安全策略求值：纯本地逻辑、零外部依赖，始终注册（让模型可策略化审批决策）。
    {
      const policyTool = new PolicyEvalTool();
      registry.register(policyTool.definition, (call, ctx) => policyTool.handle(call, ctx));
    }
    // #B2 会话检查点/回滚：checkpoint/rollback 工具（始终注册，提供 Escape 式安全网）。
    {
      const checkpointManager = new CheckpointManager(seed.storage, {
        snapshotter: new GitWorkspaceSnapshot(),
        workspaceRoot: seed.workspaceRoot,
      });
      CheckpointTool.registerCheckpointTools(registry, checkpointManager);
    }
  }

  /**
   * 装配自验证回环装饰器（P3）：把工具端口包一层，在**写类工具改了源码**后自动跑受限测试，
   * 把失败摘要回灌到该次工具结果（详见 `SelfVerifyingToolPort`）。
   *
   * 为什么在组合根定义触发条件：`MUTATING_TOOLS` 属 `core/`，而 `adapters/` **不得 import core**
   * （`arch:gate` 硬规则）。故「什么算改了源码」在此判定后以谓词注入装饰器，装饰器本身零 core 依赖。
   *
   * 假完成探测复用 `SelfChecklist`（同一份占位符口径，不另写一份规则）。
   *
   * **2026-09-19 修复（静默旁路）**：触发条件原为 `String(args['path'])`，而 `apply_patch` 的
   * `path` 按设计可省略 ⇒ 不带 path 的补丁**一次都不触发自验证**（探针实测 `runnerCalls +0`），
   * 假完成探测也因只认 `content` 而对补丁恒静默跳过。现统一改走 {@link MutationTargets}
   * （补丁头、新增行、`new_string` 全覆盖），两条静默旁路一并堵死。
   *
   * @param registry 已注册全部工具的内层端口。
   * @param policy 受控预算（命令 / 超时 / 冷却 / 每会话次数 / 摘要行数）。
   * @param workspaceRoot 工作区根（测试命令 cwd）。
   * @param verdictPredictor 可选的决策引擎（Laya）：跑测试前做一次 noul 预判（System-1 廉价信号）。undefined 表示不接。
   * @param verdictMode 决策引擎生效模式：shadow（仅经 observer 记 telemetry）/ enforce（回灌预判供模型同一步使用）。缺省 undefined（不接 verdict 时）。
   * @returns 装饰后的工具端口（对外行为除「写源码后追加回灌」外完全不变）。
   */
  public static withSelfVerify(
    registry: ToolPort,
    policy: SelfVerifyPolicy,
    workspaceRoot: string,
    runner: TestCommandRunner,
    verdictPredictor?: DecisionEngine | undefined,
    verdictMode?: 'shadow' | 'enforce' | undefined,
    verdictTrace?: DecisionTracePort | undefined,
  ): ToolPort {
    return new SelfVerifyingToolPort(registry, {
      policy,
      workspaceRoot,
      runner,
      verdictPredictor,
      ...(verdictMode !== undefined ? { verdictMode } : {}),
      ...(verdictTrace !== undefined ? { verdictTrace } : {}),
      shouldVerify: (toolName, args) =>
        MutationTargets.of(toolName, args).some((path) =>
          SelfVerifyPolicy.isVerifiableTarget(path),
        ),
      reflections: new FailureReflectionStore(workspaceRoot),
      processRewards: new ProcessRewardStore(workspaceRoot),
      probeFakeCompletion: async (toolName, args) => {
        const content = MutationTargets.addedText(toolName, args);
        if (content === undefined) {
          return undefined;
        }
        const targets = MutationTargets.of(toolName, args);
        const verdict = await new SelfChecklist().noPlaceholders(content).evaluate();
        return verdict.passed
          ? undefined
          : `产物 ${String(targets.join(`、`))} 含未完成标记（${String(verdict.failures.join(', '))}）`;
      },
    });
  }

  /**
   * 装配「写后自动诊断回灌」装饰器（P1-⑦ 后半）：写源码成功后自动取 LSP 诊断，
   * 只在确有 **error 级**诊断时把结果追加到该次工具输出（详见 {@link PostWriteDiagnosticsPort}）。
   *
   * 为什么只在 `lsp.diagnostics` 存在时装配：未实现诊断的适配器装上也只是空转，
   * 徒增一层包装（并给每次写调用多一次无意义的 await）；`lsp` 未注入时同理直接返回内层。
   *
   * @param inner 内层工具端口（已注册全部工具）。
   * @param lsp LSP 端口（须实现可选的 `diagnostics`）。
   * @param workspaceRoot 工作区根（把相对目标解析为绝对路径）。
   * @returns 装饰后的工具端口；LSP 未实现诊断时原样返回 `inner`。
   */
  public static withPostWriteDiagnostics(
    inner: ToolPort,
    lsp: LspPort,
    workspaceRoot: string,
  ): ToolPort {
    const diagnose = lsp.diagnostics;
    if (diagnose === undefined) {
      return inner;
    }
    return new PostWriteDiagnosticsPort(inner, {
      workspaceRoot,
      diagnostics: (file) => diagnose.call(lsp, file),
      shouldCheck: (toolName, args) =>
        MutationTargets.of(toolName, args).some((path) =>
          SelfVerifyPolicy.isVerifiableTarget(path),
        ),
    });
  }

  /**
   * 演示 worker 注册表（仅供**测试与离线演示**显式注入）。
   *
   * 为什么加了这条限定（2026-09-26 审计 F1）：它曾被当作 `delegate` 的**生产默认后端**，
   * 而演示桩恒返回 `ok:true` + 固定文案 —— 模型拿到的是**伪造的委派成功**并据此继续往下做。
   * 现在生产装配在 `workers === undefined` 时**根本不注册** `delegate`（工具不存在优于工具撒谎），
   * 本方法退化为纯粹的测试夹具。
   */
  public static demoWorkers(): WorkerRegistry {
    const registry = new WorkerRegistry();
    registry.register(new SimpleWorker('demo-a', `demo-a 完成任务`));
    registry.register(new SimpleWorker('demo-b', `demo-b 完成任务`));
    return registry;
  }

  /**
   * 默认工具端口：条目由 {@link ConfigToolRegistry.registerCoreTools}（文件读写/检索/执行/委派）、
   * {@link ConfigToolRegistry.registerAgentTools}（子代理/目标/工作流/待办/提问/计划/检索发现）、
   * {@link ConfigToolRegistry.registerAuxiliaryTools}（记忆、预算、LSP、身份、策略，**按注入端口条件注册**）
   * 三处汇总而成，故不写死总数——总数随 `longTerm`/`costBudget`/`lsp`/`identity` 是否为 undefined 而变
   * （实测 `ConfigFactory.build` 默认路径 37 个——M22 后恒含 remember/recall/view_image/view_media；LSP 按服务器能力注入后最多 45）。另可经 `extraTools` 追加自定义工具，
   * 且**同名时显式注入覆盖内置默认**（先反注册再注册，便于整体替换 `web_fetch` 等内置实现）。
   * web_search 默认不注册：它依赖外部搜索实现，未配置时会让模型反复调用并批量失败；需要时通过 extraTools 注入 {@link WebSearchTool}。
   * web_fetch / view_image 默认注册：前者自带实现（零密钥），后者只读本地图片——都不会"未配置即批量失败"。
   * 两个后置装饰器按条件叠加（都属"写后质量信号"，不装配即零行为）：
   *  - `lsp.diagnostics` 可用 ⇒ {@link ConfigToolRegistry.withPostWriteDiagnostics}（写后错误级诊断）；
   *  - `selfVerify` 非空（P3）⇒ {@link ConfigToolRegistry.withSelfVerify}（写源码后跑受限测试并回灌失败摘要）。 */
  public static defaultTools(
    seed: SubagentPortSeed,
    extraTools: readonly ExtraTool[] | undefined,
    workers: WorkerRegistryPort | undefined,
    planning: {
      readonly todo: TodoPort;
      readonly plan: PlanPort;
      readonly userResponder: UserResponder;
      readonly planMode: boolean;
      readonly scratchpad: ScratchpadPort;
    },
    discovery: ToolDiscoveryPort,
    retrieval: RetrievalPort,
    deferredTools: readonly string[] | undefined,
    longTerm: LongTermMemoryPort | undefined,
    costBudget: CostBudget | undefined,
    lsp: LspPort | undefined,
    identity: AgentIdentityPort | undefined,
    selfVerify?: SelfVerifyPolicy | undefined,
    decisionEngine?: DecisionEngine | undefined,
    verdictMode?: 'shadow' | 'enforce' | undefined,
    verdictTrace?: DecisionTracePort | undefined,
  ): DefaultToolsResult {
    const registry = new RegistryToolPort();
    ConfigToolRegistry.registerCoreTools(registry, seed, workers, planning);
    // P1-⑦ 写后自动诊断：装配了 LSP 且适配器支持 diagnostics 时包一层（否则原样返回）。
    const withDiagnostics =
      lsp === undefined
        ? registry
        : ConfigToolRegistry.withPostWriteDiagnostics(registry, lsp, seed.workspaceRoot);
    // 多候选补丁只在自验证开启时注册：它需要可探测/显式测试命令，否则只会多一个失败面。
    const verification = selfVerify === undefined ? undefined : {
      policy: selfVerify,
      runner: new ShellTestCommandRunner(seed.sandbox, ConfigToolRegistry.codeExecutorGate(seed)),
    };
    // P3 自验证回环：仅在策略存在（= 仓库有测试脚本且配置开启）时包装；
    // 缺省不包装 ⇒ 与 P3 之前逐字等价（零行为变更）。
    //
    // 2026-12-12 CR R3-U6：装饰器在 `registerAgentTools` **之前**包好，并把装饰后的端口作为
    // 子代工具视图的内层端口。装饰器自身按 `context.workspaceRoot` 在调用期解析根，故子代理
    // 在隔离树里的写同样触发自验证/写后诊断（此前子代理直接拿裸注册表，两条装饰全部旁路）。
    const port =
      verification === undefined
        ? withDiagnostics
        : ConfigToolRegistry.withSelfVerify(
            withDiagnostics,
            verification.policy,
            seed.workspaceRoot,
            verification.runner,
            decisionEngine,
            verdictMode,
            verdictTrace,
          );
    const toolIndex = ConfigToolRegistry.registerAgentTools(
      registry,
      seed,
      planning,
      discovery,
      retrieval,
      port,
    );
    ConfigToolRegistry.registerAuxiliaryTools(
      registry,
      seed,
      longTerm,
      planning.scratchpad,
      costBudget,
      lsp,
      identity,
    );
    if (verification !== undefined) {
      const candidates = new PatchCandidatesTool(seed.workspaceRoot, {
        decisionEngine,
        policy: verification.policy,
        runner: verification.runner,
        // 2026-12-12 CR R3-U4：生产路径把候选写入隔离拷贝，真实工作区在试验期间不被改写。
        staging: true,
      });
      registry.register(candidates.definition, (call, context) => candidates.handle(call, context));
      const workflows = new WorkflowMemoryTool(new WorkflowMemoryStore(seed.workspaceRoot));
      registry.register(workflows.definition, (call, context) => workflows.handle(call, context));
    }
    for (const extra of extraTools ?? []) {
      // 显式注入**优先于内置默认**：`web_fetch` / `view_image` 等内置工具允许被调用方整体替换
      // （如换成带鉴权的抓取实现）。故先反注册同名内置再注册，避免撞上 `RegistryToolPort` 的重名拦截。
      // 重名拦截本身不放松——它留在**内置注册**处，专门拦「内置之间互撞」这类真缺陷。
      registry.unregister(extra.definition.name);
      registry.register(extra.definition, extra.handler);
    }
    // **统一重建一次**（2026-10-27）：`toolIndex` 在 `registerAgentTools` 里建好，而
    // `registerAuxiliaryTools`（policy_eval / checkpoint / 记忆 / LSP / 身份等）、补丁候选与
    // extraTools 都在其后注册。旧实现只在「selfVerify 存在」或「extraTools 非空」时重建，
    // 于是默认路径下这些工具**直载可见、tool_search 却永远搜不到**（真模型实测：模型反复检索
    // `policy_eval`/`checkpoint` 得到 count:0，空转 63 次）。工具数只有几十个，重建代价可忽略；
    // 顺序必须放在所有注册之后、`markDeferred` 之前（2026-10-03 修 T6 的 extraTools 重建并入此处）。
    toolIndex.reindex(registry.list());
    if (deferredTools !== undefined && deferredTools.length > 0) {
      registry.markDeferred(deferredTools);
    }
    // M22 插件切片：`PluginStackAssembler` 需要**裸注册表**（装饰器不转发 register/unregister，
    // 插件工具的注册/回收必须落在原表上），故与装饰后端口一起返回。
    return { port, registry };
  }
}
export type { DefaultToolsResult } from "./configToolRegistry/defaultToolsResult.ts";
