import { TOOL_NAMES } from '../../../../contracts/ports/tool/toolNames.ts';
import type { SpillPort } from '../../../../contracts/ports/memory/spill/spillPort.ts';
import { ToolTexts } from '../../../util/api/toolMessages.ts';
import type { ToolCall } from '../../../../contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../contracts/ports/tool/tool/toolContext.ts';
import type { ToolDefinition } from '../../../../contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolResult } from '../../../../contracts/ports/tool/tool/toolResult.ts';

/**
 * @beta
 * 外溢内容读回工具：按外溢 id 取回被外溢的完整工具输出。
 */
export class SpillReadTool {
  /** 工具定义。 */
  public readonly definition: ToolDefinition = {
    name: TOOL_NAMES.spillRead,
    description: ToolTexts.description(TOOL_NAMES.spillRead),
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: ToolTexts.parameter(TOOL_NAMES.spillRead, 'id') },
      },
      required: ['id'],
    },
  };

  /**
   * @param port 外溢端口（按 id 读回被移出上下文的完整输出）。
   */
  public constructor(private readonly port: SpillPort) {}

  /** 读回外溢内容。
   * @param call 工具调用（实参含外溢 id）。
   * @param _context 工具上下文（本工具未使用，忽略）。
   * @returns 执行结果：成功附完整外溢文本；id 不存在返回失败。
   */
  public async handle(call: ToolCall, _context: ToolContext): Promise<ToolResult> {
    const spillId = String(call.arguments['id'] ?? '');
    const content = await this.port.read(spillId);
    if (content === undefined) {
      return { callId: call.id, ok: false, error: `外溢内容不存在: ${String(spillId)}` };
    }
    return { callId: call.id, ok: true, output: content };
  }
}
