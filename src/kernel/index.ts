/**
 * OmniKernel 执行内核公开入口。
 *
 * 只导出**可嵌入**的组合根、主循环与默认适配器；不导出应用层（CLI / Web / TUI），
 * 也不导出 `kernel` 内部实现细节。公开面总数由 `src/index.ts` 统一控制在 ≤60。
 */
export { Agent } from './core/agent.ts';
export { Runtime } from './composition/runtime.ts';
export { ConfigFactory } from './config/configFactory.ts';
export { AgentFactory } from './config/agentFactory.ts';
export { OmniHome } from './util/omniHome.ts';
export { BuiltinDefaults } from './util/builtinDefaults.ts';

export { MockModel } from './adapters/model/mockModel.ts';
export { OpenAiCompatibleModel } from './adapters/model/openAiCompatibleModel.ts';
export type { OpenAiCompatibleConfig } from './adapters/model/openAiCompatibleModel.ts';
export { AnthropicModel } from './adapters/model/anthropicModel.ts';
export type { AnthropicModelConfig } from './adapters/model/anthropicModel.ts';

export { MemoryStorage } from './adapters/storage/memoryStorage.ts';
export { JsonlStorage } from './adapters/storage/jsonlStorage.ts';
export { SilentEventPort } from './adapters/event/silentEventPort.ts';

export { AutoApproval } from './adapters/approval/autoApproval.ts';
export { DenyApproval } from './adapters/approval/denyApproval.ts';
export { RuleApproval } from './adapters/approval/ruleApproval.ts';
export type { RuleApprovalOptions } from './adapters/approval/ruleApproval.ts';
export { PassthroughSandbox } from './adapters/sandbox/passthroughSandbox.ts';
export { PolicySandbox } from './adapters/sandbox/policySandbox.ts';
export type { PolicySandboxOptions } from './adapters/sandbox/policySandbox.ts';

export { ShellTool } from './adapters/tool/shell/shellTool.ts';
export { ReadFileTool } from './adapters/tool/fs/readFileTool.ts';
export { WriteFileTool } from './adapters/tool/fs/writeFileTool.ts';
export { EditFileTool } from './adapters/tool/fs/editFileTool.ts';
export { GlobTool } from './adapters/tool/fs/globTool.ts';
export { GrepTool } from './adapters/tool/fs/grepTool.ts';
