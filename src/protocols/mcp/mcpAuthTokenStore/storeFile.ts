import type { McpStoredToken } from "./mcpStoredToken.ts";

/** 文件形状。 */
export interface StoreFile {
  readonly version: 1;
  readonly tokens: Record<string, McpStoredToken>;
}
