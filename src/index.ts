/**
 * OmniKernel 公开入口（2026-11-02 首次切分的最小面）。
 *
 * 纪律：只导出 `contracts` / `kernel` / `protocols` 内的符号；
 * 任何 `apps/` 的再导出都不得出现在这里（那是应用层，不是内核）。
 */
export { API_VERSION } from './version.ts';
export { Agent } from './kernel/core/agent.ts';
export type { AgentResult } from './kernel/core/agent.ts';
export { OmniHome } from './kernel/util/omniHome.ts';
export { BuiltinDefaults } from './kernel/util/builtinDefaults.ts';
