import { TOOL_NAMES } from './toolNames.ts';

/**
 * 工具 → 「动作目标」参数名（**声明式单一来源**）。
 *
 * ## 为什么必须按工具声明，而不能按参数名猜
 *
 * 旧实现 `arguments['command'] ?? arguments['path'] ?? arguments['url']` 让**参数名**决定
 * 审批/沙箱看到的目标。模型只要在工具入参里多塞一个与本工具无关的键（`write_file` 带
 * `command`），审批弹框、规则匹配、CapFlow 确认门与沙箱检查就会看到假目标——「批准改
 * README、实际写 `.git/hooks/pre-commit`」。参数解析层（`ToolArgumentParser`）原样放行未知
 * 键，所以这条错位是可触发的，而不是理论风险。
 *
 * ## 收录口径（只收「真正决定沙箱动作」的参数）
 *
 * 目标同时喂给**审批展示**与**沙箱动作**：沙箱按工具类别把目标解释为路径 / 命令。
 * 因此只有「该参数就是路径或命令本体」的工具才登记；查询词 / 标签 / 作业 id 这类
 * 非动作目标一律登记为空数组，退回工具名（与旧行为一致，且不会让沙箱把查询词当命令解析）。
 *
 * 表里没有的工具（插件/宿主自定义）走 `ToolTargets` 的**候选并集**兜底：
 * 把所有候选都展示/检查，宁可多问不可漏看。
 */
export const TOOL_TARGET_ARGUMENTS: Readonly<Record<string, readonly string[]>> = {
  // ---- 文件读写族：目标 = path ----
  [TOOL_NAMES.readFile]: ['path'],
  [TOOL_NAMES.listDir]: ['path'],
  [TOOL_NAMES.glob]: ['path'],
  [TOOL_NAMES.grep]: ['path'],
  [TOOL_NAMES.writeFile]: ['path'],
  [TOOL_NAMES.edit]: ['path'],
  [TOOL_NAMES.viewImage]: ['path'],
  [TOOL_NAMES.viewMedia]: ['path'],
  // ---- 命令族：目标 = command ----
  [TOOL_NAMES.shell]: ['command'],
  [TOOL_NAMES.shellJob]: ['command'],
  [TOOL_NAMES.shellInteractive]: ['command'],
  // ---- 代码 / 网络 ----
  [TOOL_NAMES.runCode]: ['code'],
  [TOOL_NAMES.webFetch]: ['url'],
  // 落盘目标是 output_path（写类沙箱裁决看它）；url 只作审批展示的第二目标。
  [TOOL_NAMES.browserScreenshot]: ['output_path', 'url'],
  [TOOL_NAMES.browserAct]: ['url'],
  // ---- 记忆族：`memory` 的 `command` 是**操作名**（view/create/...），目标在 path ----
  [TOOL_NAMES.memoryDirectory]: ['path'],
  // ---- 查询 / 标签 / id 类：不是沙箱动作目标，退回工具名（旧行为）----
  [TOOL_NAMES.workflowMemory]: [],
  [TOOL_NAMES.checkpoint]: [],
  [TOOL_NAMES.rollback]: [],
  [TOOL_NAMES.remember]: [],
  [TOOL_NAMES.recall]: [],
  [TOOL_NAMES.memorySearch]: [],
  [TOOL_NAMES.scratchpad]: [],
  [TOOL_NAMES.sketchWrite]: [],
  [TOOL_NAMES.todoWrite]: [],
  [TOOL_NAMES.todoRead]: [],
  [TOOL_NAMES.planRead]: [],
  [TOOL_NAMES.planWrite]: [],
  [TOOL_NAMES.planPresent]: [],
  [TOOL_NAMES.askUser]: [],
  [TOOL_NAMES.toolSearch]: [],
  [TOOL_NAMES.spillRead]: [],
  [TOOL_NAMES.budgetStatus]: [],
  [TOOL_NAMES.capabilityMetadata]: [],
  [TOOL_NAMES.getVariable]: [],
  [TOOL_NAMES.webSearch]: [],
  [TOOL_NAMES.policyEval]: [],
  [TOOL_NAMES.reviewDiff]: [],
  [TOOL_NAMES.agentIdentity]: [],
  // ---- 派生/编排：载荷由 approvalText 摘要展示（不在这里重复声明）----
  [TOOL_NAMES.subagent]: [],
  [TOOL_NAMES.delegate]: [],
  [TOOL_NAMES.runGoal]: [],
  [TOOL_NAMES.runWorkflow]: [],
  [TOOL_NAMES.runPlan]: [],
  // ---- LSP 只读查询族：file 是查询范围，不是沙箱动作目标 ----
  [TOOL_NAMES.lspGoToDefinition]: [],
  [TOOL_NAMES.lspFindReferences]: [],
  [TOOL_NAMES.lspHover]: [],
  [TOOL_NAMES.lspStatus]: [],
  [TOOL_NAMES.lspDiagnostics]: [],
  [TOOL_NAMES.lspDocumentSymbols]: [],
  [TOOL_NAMES.lspCodeAction]: [],
  [TOOL_NAMES.lspWorkspaceSymbols]: [],
};
