import type { InstructionReader } from "./instructionReader.ts";

/**
 * 加载仓库常驻指令（AGENTS.md / CLAUDE.md / llms.txt），按业界约定分层合并。
 *
 * 层级（优先级从低到高）：
 * 1. 用户级：`~/.omniharness/`、`~/.claude/` 下的同名文件；
 * 2. 项目级：工作区根目录下的 `AGENTS.md`（存在 `AGENTS.override.md` 时整体取代）、`CLAUDE.md`、`CLAUDE.local.md`；
 * 3. 子目录级：从工作区根到 `cwd` 的每一级同名文件（越靠近 cwd 越优先）。
 *
 * `llms.txt` 作为独立段落附在末尾（文档可发现性约定），不参与层级覆盖。
 * 任何单文件读取失败都静默跳过，绝不因指令文件问题阻断主流程。
 *
 * @returns 无可用指令时返回 `null`（调用方应跳过注入，而非注入空串）。
 */
/** 候选文件合并上下文（避免在深层循环里重复传递散参数）。 */
export interface MergeContext {
  /** 工作区根目录（`@import` 越界判定的边界）。 */
  readonly workspaceRoot: string;
  /** 文件读取器。 */
  readonly read: InstructionReader;
  /** 总字节上限。 */
  readonly maxBytes: number;
}
