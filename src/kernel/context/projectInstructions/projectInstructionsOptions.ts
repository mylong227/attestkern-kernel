import type { InstructionReader } from "./instructionReader.ts";

/** 常驻指令加载选项。 */
export interface ProjectInstructionsOptions {
  /** 工作区根目录（项目级指令与子目录级指令的起点）。 */
  readonly workspaceRoot: string;
  /** 当前工作目录（决定子目录级指令加载深度）；默认 `process.cwd()`。 */
  readonly cwd?: string;
  /** 用户主目录（用户级指令）；默认 `os.homedir()`。 */
  readonly home?: string;
  /** 总字节上限；默认 {@link DEFAULT_INSTRUCTIONS_MAX_BYTES}。 */
  readonly maxBytes?: number;
  /** 文件读取器；默认 `node:fs/promises` 的 `readFile`。 */
  readonly read?: InstructionReader;
  /** 是否加载 `llms.txt`（文档可发现性约定）；默认 true。 */
  readonly includeLlmsTxt?: boolean;
}
