import type { McpPromptDescriptor } from "../mcpProtocolTypes.ts";

/**
 * @beta
 * 提示模板后端端口：暴露 prompts/list + prompts/get。
 */
export interface PromptPort {
  readonly name: string;
  list(): Promise<readonly McpPromptDescriptor[]>;
  get(name: string, args: Record<string, unknown>): Promise<string>;
}
