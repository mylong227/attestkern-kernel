export const TOOL_NAMES = {
  /** 读文件。 */
  readFile: 'read_file',
  /** 列目录。 */
  listDir: 'list_dir',
  /** 文件名 glob 匹配。 */
  glob: 'glob',
  /** 内容检索（正则）。 */
  grep: 'grep',
  /** 写文件（整文件覆盖）。 */
  writeFile: 'write_file',
  /** 精确字符串替换编辑。 */
  edit: 'edit',
  /** 应用 unified diff 补丁。 */
  applyPatch: 'apply_patch',
  /** 多候选补丁：逐候选跑真实测试，只写回最优。 */
  patchCandidates: 'patch_candidates',
  /** 任务级 workflow 记忆（记/取成功工具序列）。 */
  workflowMemory: 'workflow_memory',
  /** 前台命令执行。 */
  shell: 'shell',
  /** 后台作业管理（启动/查询/kill）。 */
  shellJob: 'shell_job',
  /** 交互式 PTY（vim/htop 等）。 */
  shellInteractive: 'shell_interactive',
  /** 一次性代码执行（沙箱内跑片段）。 */
  runCode: 'run_code',
  /** 委派给 worker。 */
  delegate: 'delegate',
  /** 派生子智能体。 */
  subagent: 'subagent',
  getVariable: 'get_variable',
  /** 网页截图落盘。 */
  browserScreenshot: 'browser_screenshot',
  /** 浏览器交互动作（点击/输入/滚动/ARIA/console；ACT-01）。 */
  browserAct: 'browser_act',
  /** 回滚工作区文件 / 截断事件流。 */
  rollback: 'rollback',
  /** 落盘检查点快照。 */
  checkpoint: 'checkpoint',
  /** 写长期记忆。 */
  remember: 'remember',
  /** 读长期记忆。 */
  recall: 'recall',
  /** 跨上下文重置的工作便签（交接物；T3.4，2026-11-01 接线收口）。 */
  scratchpad: 'scratchpad',
  /** 长期记忆检索。 */
  memorySearch: 'memory_search',
  /** `/memories` 目录式记忆（Anthropic memory tool 兼容六命令；R3）。 */
  memoryDirectory: 'memory',
  /** 写待办清单。 */
  todoWrite: 'todo_write',
  /** 读待办清单。 */
  todoRead: 'todo_read',
  /**
   * 读资产协议元数据（Wave D · ADR-0011）：MCP Registry 风格的**公开**元数据导出面
   * （类型/版本/默认档位/资产名与档位），供 MCP 客户端在回环或远端消费。
   * **只读**：不进 {@link MUTATING_TOOL_NAMES}（它不落盘、不改事件流）。
   */
  capabilityMetadata: 'capability_metadata',
  /** 读计划。 */
  planRead: 'plan_read',
  /** 写计划。 */
  planWrite: 'plan_write',
  /** 提交计划供批准。 */
  planPresent: 'plan_present',
  /** 向用户提问。 */
  askUser: 'ask_user',
  /** 按需发现延迟加载的工具。 */
  toolSearch: 'tool_search',
  /** 读回已外溢的大结果。 */
  spillRead: 'spill_read',
  /** 查询成本预算（花费 / 剩余 / 是否已熔断）。 */
  budgetStatus: 'budget_status',
  /** 写草图便签（延续上下文用）。 */
  sketchWrite: 'sketch_write',
  /** 查看图片（png/jpg/gif/webp 等，作为附件交给模型）。 */
  viewImage: 'view_image',
  /** 按时间抽帧查看动画 GIF / 视频（每帧作为图片交给模型）。 */
  viewMedia: 'view_media',
  /** 联网搜索。 */
  webSearch: 'web_search',
  /** 抓取网页。 */
  webFetch: 'web_fetch',
  /** 策略求值（只读）。 */
  policyEval: 'policy_eval',
  /** 独立审查一段 diff（只读；不接收父会话历史）。 */
  reviewDiff: 'review_diff',
  /** Agent 密码学身份（只读）。 */
  agentIdentity: 'agent_identity',
  /** 自主目标循环（编排入口）。 */
  runGoal: 'run_goal',
  /** DAG 工作流编排（编排入口）。 */
  runWorkflow: 'run_workflow',
  /** 按当前 todo 计划执行 DAG（自动并行就绪步骤）。 */
  runPlan: 'run_plan',
  // ---- LSP 只读查询族（原名常量在 `adapters/lsp/lspToolNames.ts`，现统一指向本表）----
  /** 跳到定义。 */
  lspGoToDefinition: 'lsp_go_to_definition',
  /** 查引用。 */
  lspFindReferences: 'lsp_find_references',
  /** 悬停信息。 */
  lspHover: 'lsp_hover',
  /** 语言服务器状态。 */
  lspStatus: 'lsp_status',
  /** 诊断。 */
  lspDiagnostics: 'lsp_diagnostics',
  /** 文档符号。 */
  lspDocumentSymbols: 'lsp_document_symbols',
  /** 代码动作。 */
  lspCodeAction: 'lsp_code_action',
  /** 工作区符号。 */
  lspWorkspaceSymbols: 'lsp_workspace_symbols',
} as const;

/** 工具名联合类型（字面量并集，便于穷举与收窄）。 */
export type ToolName = (typeof TOOL_NAMES)[keyof typeof TOOL_NAMES];
