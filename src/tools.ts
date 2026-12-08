/**
 * 工具类导出（`@omniharness/kernel/tools` 子路径，2026-11-04 M4.3 下沉）。
 *
 * 为什么下沉：顶层公开面 ≤60 的名额属于「回执/审计 API」（M5 主战场）；
 * 这 6 个内置工具是**演示级实现**（真实系统会注入自己的 ToolPort），占顶层一格
 * 换不来可审计性。语义零变化——只搬位置（PLAN §5 明确不做语义改动）。
 * 子路径入口不承诺兼容（与 protocols 同一口径）：取用请从本文件。
 */
export { ShellTool } from './kernel/adapters/tool/shell/shellTool.ts';
export { ReadFileTool } from './kernel/adapters/tool/fs/readFileTool.ts';
export { WriteFileTool } from './kernel/adapters/tool/fs/writeFileTool.ts';
export { EditFileTool } from './kernel/adapters/tool/fs/editFileTool.ts';
export { GlobTool } from './kernel/adapters/tool/fs/globTool.ts';
export { GrepTool } from './kernel/adapters/tool/fs/grepTool.ts';
export { MemoryDirectoryTool } from './kernel/adapters/tool/memory/memoryDirectoryTool.ts';
export { MemoryConsolidator } from './kernel/core/memory/memoryConsolidator.ts';
