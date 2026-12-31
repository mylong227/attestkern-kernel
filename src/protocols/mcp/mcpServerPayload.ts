import type { PromptPort } from '../../contracts/ports/mcp/mcpServerOptions.ts';
import type { McpServerContent } from '../../contracts/ports/mcp/mcpServerOptions/mcpServerContent.ts';
import type { McpResourceValue } from '../../contracts/ports/mcp/mcpServerOptions/mcpResourceValue.ts';
import { McpError } from './mcpError.ts';
import { McpProtocol } from './mcpProtocol.ts';

/** 只发送协议列出的内容字段，避免透传对象上的本地路径等宿主元数据。 */
export class McpServerPayload {
  public static prompt(name: string, value: Awaited<ReturnType<PromptPort['get']>>, limit: number) {
    const messages = typeof value === 'string'
      ? [{ role: 'user', content: { type: 'text', text: value } }]
      : value.map(({ role, content }) => {
        if (role !== 'user' && role !== 'assistant') throw new McpError(McpProtocol.ERROR_INTERNAL, '提示消息角色无效');
        return { role, content: this.content(content) };
      });
    return this.bounded({ description: name, messages }, limit);
  }

  public static resource(value: McpResourceValue): McpResourceValue {
    if (typeof value.uri !== 'string' || !value.uri ||
        (value.mimeType !== undefined && typeof value.mimeType !== 'string')) {
      throw new McpError(McpProtocol.ERROR_INTERNAL, '资源标识或媒体类型无效');
    }
    const fields = { uri: value.uri, ...(value.mimeType === undefined ? {} : { mimeType: value.mimeType }) };
    if (typeof value.text === 'string' && value.blob === undefined) return { ...fields, text: value.text };
    if (value.text === undefined && this.binary(value.blob)) return { ...fields, blob: value.blob };
    throw new McpError(McpProtocol.ERROR_INTERNAL, '资源内容无效');
  }

  public static content(block: McpServerContent): McpServerContent {
    if (block.type === 'text' && typeof block.text === 'string') return { type: 'text', text: block.text };
    if (block.type === 'resource') return { type: block.type, resource: this.resource(block.resource) };
    if ((block.type === 'image' || block.type === 'audio') && this.binary(block.data) &&
        typeof block.mimeType === 'string' && block.mimeType.startsWith(block.type + '/')) {
      return { type: block.type, mimeType: block.mimeType, data: block.data };
    }
    throw new McpError(McpProtocol.ERROR_INTERNAL, '内容块无效');
  }

  public static bounded<T extends object>(result: T, limit: number): T {
    if (Buffer.byteLength(JSON.stringify(result)) > limit) {
      throw new McpError(McpProtocol.ERROR_INTERNAL, '内容超过响应上限');
    }
    return result;
  }

  private static binary(value: unknown): value is string {
    return typeof value === 'string' && Buffer.from(value, 'base64').toString('base64') === value;
  }
}
