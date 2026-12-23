import { ErrorMessage } from '../../../../foundation/errorMessage.ts';
import { TOOL_NAMES } from '../../../../contracts/ports/tool/toolNames.ts';
import { readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { ToolCall } from '../../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../../../contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolResult } from '../../../../contracts/ports/tool/tool/toolResult.ts';
import { WorkspaceGuard } from '../../../util/api/workspace.ts';
import { ToolWorkspaceRoot } from '../../../util/api/workspaceFiles.ts';
import { ToolTexts } from '../../../util/api/toolMessages.ts';

/** 列目录工具：仅限工作区内，列出条目（名称 + 类型）。 */
export class ListDirTool {
  /** 工具定义。 */
  public readonly definition: ToolDefinition = {
    name: TOOL_NAMES.listDir,
    description: ToolTexts.description(TOOL_NAMES.listDir),
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: ToolTexts.parameter(TOOL_NAMES.listDir, 'path') },
      },
    },
  };

  /**
   * @param workspaceRoot 工作区根目录（目录目标必须落在其内，越界即拒绝）。
   */
  public constructor(private readonly workspaceRoot: string) {}

  /** 列出目录。
   * @param call 工具调用（实参可选 path，默认根目录）。
   * @param context 工具上下文（其 workspaceRoot 优先——子智能体据此落到隔离工作树）。
   * @returns 执行结果：成功附条目列表（`[d]`/`[f]` 前缀）；越界或读取失败返回失败。
   */
  public async handle(call: ToolCall, context: ToolContext): Promise<ToolResult> {
    const relative = String(call.arguments['path'] ?? '.');
    const root = ToolWorkspaceRoot.of(this.workspaceRoot, context);
    const guard = new WorkspaceGuard(root);
    if (!guard.isInside(relative)) {
      return { callId: call.id, ok: false, error: `路径越界: ${String(relative)}` };
    }
    try {
      const entries = await readdir(resolve(root, relative), { withFileTypes: true });
      // 与原生 list_dir 一致，按文件名的 UTF-16 码元排序，不受文件系统枚举顺序影响。
      entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
      const lines = entries.map((entry) => `${entry.isDirectory() ? '[d]' : '[f]'} ${entry.name}`);
      return { callId: call.id, ok: true, output: lines.join('\n') };
    } catch (error) {
      const detail = ErrorMessage.of(error);
      if (/ENOENT|no such file/i.test(detail)) {
        return {
          callId: call.id,
          ok: false,
          errorCode: 'not-found',
          error:
            `目录不存在: ${String(relative)}（工作区根：${String(root)}）。` +
            `可用 list_dir 查看上级目录，或用 glob 按路径查找；注意大小写与路径分隔符。`,
        };
      }
      return { callId: call.id, ok: false, error: detail };
    }
  }
}
