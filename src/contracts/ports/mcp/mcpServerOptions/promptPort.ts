import type { McpPromptDescriptor } from "../mcpProtocolTypes.ts";
import type { McpInputRequiredPort } from '../mcpInputRequiredPort.ts';
import type { McpServerContent } from './mcpServerContent.ts';

/**
 * @beta
 * 提示模板后端端口：暴露 prompts/list + prompts/get。
 */
export interface PromptPort {
  readonly name: string;
  list(): Promise<readonly McpPromptDescriptor[]>;
  readonly inputRequired?: McpInputRequiredPort;
  get(name: string, args: Record<string, unknown>): Promise<string | readonly {
    readonly role: 'user' | 'assistant';
    readonly content: McpServerContent;
  }[]>;
}
