import type { McpRichContent } from "./mcpRichContent.ts";
import type { McpTextContent } from "./mcpTextContent.ts";

/**
 * @beta
 * MCP 内容块（文本或非文本）。
 */
export type McpContentBlock = McpTextContent | McpRichContent;
