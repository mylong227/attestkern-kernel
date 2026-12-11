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
 * 本表把「每个工具真正的目标参数」写成数据：门禁侧只认这里的键，工具侧只读自己的键，
 * 两边口径由同一行数据保证。表里没有的工具（插件/宿主自定义）走
 * `ToolTargets` 的并集兜底（把所有候选都展示/检查，宁可多问不可漏看）。
 *
 * ## 取值口径
 *
 * - 一个工具多个目标参数时按**展示顺序**排列（如 `browser_screenshot` 先 url 后 output_path）；
 * - 空数组表示「该工具没有单一动作目标」（如 `todo_write`、`ask_user`）；
 * - `apply_patch` / `patch_candidates` 不在表内：它们的目标来自补丁头，由
 *   `UnifiedDiffTargets` 解析后与工具写盘侧共用同一份结果。
 */
export const TOOL_TARGET_ARGUMENTS: Readonly<Record<string, readonly string[]>> = {
  // ---- 文件读写族：目标 = path ----
  [TOOL_NAMES.readFile]: ['path'],
  [TOOL_NAMES.listDir]: ['path'],
  [TOOL_NAMES.glob]: ['pattern', 'path'],
  [TOOL_NAMES.grep]: ['pattern', 'path'],
  [TOOL_NAMES.writeFile]: ['path'],
  [TOOL_NAMES.edit]: ['path'],
  [TOOL_NAMES.viewImage]: ['path'],
  [TOOL_NAMES.viewMedia]: ['path'],
  [TOOL_NAMES.checkpoint]: ['label'],
  [TOOL_NAMES.rollback]: ['label'],
  // ---- 命令族：目标 = command（**不能**被同名参数之外的键抢占）----
  [TOOL_NAMES.shell]: ['command'],
  [TOOL_NAMES.shellJob]: ['command', 'job_id'],
  [TOOL_NAMES.shellInteractive]: ['command', 'session_id'],
  // ---- 代码 / 网络 ----
  [TOOL_NAMES.runCode]: ['code'],
  [TOOL_NAMES.webFetch]: ['url'],
  [TOOL_NAMES.webSearch]: ['query'],
  // 落盘目标是 output_path（写类沙箱裁决看它）；url 只作审批展示的第二目标。
  [TOOL_NAMES.browserScreenshot]: ['output_path', 'url'],
  [TOOL_NAMES.browserAct]: ['action', 'url'],
  // ---- 记忆族：`memory` 的 `command` 是**操作名**（view/create/...），目标在 path ----
  [TOOL_NAMES.memoryDirectory]: ['path'],
  [TOOL_NAMES.remember]: ['path'],
  [TOOL_NAMES.recall]: ['query'],
  [TOOL_NAMES.memorySearch]: ['query'],
  [TOOL_NAMES.scratchpad]: ['path'],
  [TOOL_NAMES.sketchWrite]: ['name'],
  // ---- 派生/编排：载荷由 approvalText 摘要展示（不在这里重复声明）----
  [TOOL_NAMES.subagent]: [],
  [TOOL_NAMES.delegate]: [],
  [TOOL_NAMES.runGoal]: [],
  [TOOL_NAMES.runWorkflow]: [],
  [TOOL_NAMES.runPlan]: [],
  // ---- 无单一目标 ----
  [TOOL_NAMES.workflowMemory]: [],
  [TOOL_NAMES.todoWrite]: [],
  [TOOL_NAMES.todoRead]: [],
  [TOOL_NAMES.planRead]: [],
  [TOOL_NAMES.planWrite]: [],
  [TOOL_NAMES.planPresent]: [],
  [TOOL_NAMES.askUser]: [],
  [TOOL_NAMES.spillRead]: ['id'],
  [TOOL_NAMES.budgetStatus]: [],
  [TOOL_NAMES.capabilityMetadata]: [],
  [TOOL_NAMES.toolSearch]: ['query'],
  [TOOL_NAMES.getVariable]: ['name'],
  [TOOL_NAMES.policyEval]: ['spec'],
  [TOOL_NAMES.reviewDiff]: ['diff'],
  [TOOL_NAMES.agentIdentity]: [],
  // ---- LSP 只读查询族：目标 = file（workspace_symbols 用 query）----
  [TOOL_NAMES.lspGoToDefinition]: ['file'],
  [TOOL_NAMES.lspFindReferences]: ['file'],
  [TOOL_NAMES.lspHover]: ['file'],
  [TOOL_NAMES.lspStatus]: [],
  [TOOL_NAMES.lspDiagnostics]: ['file'],
  [TOOL_NAMES.lspDocumentSymbols]: ['file'],
  [TOOL_NAMES.lspCodeAction]: ['file'],
  [TOOL_NAMES.lspWorkspaceSymbols]: ['query'],
};
