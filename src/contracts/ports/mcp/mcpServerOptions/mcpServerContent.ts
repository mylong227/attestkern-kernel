import type { McpResourceValue } from './mcpResourceValue.ts';
import type { McpTextContent } from '../mcpProtocolTypes/mcpTextContent.ts';

/** 服务端发送的原生内容块。客户端保真转述中的 raw 与摘要不进入协议响应。 */
export type McpServerContent = McpTextContent
  | { readonly type: 'image' | 'audio'; readonly data: string; readonly mimeType: string }
  | { readonly type: 'resource'; readonly resource: McpResourceValue };
