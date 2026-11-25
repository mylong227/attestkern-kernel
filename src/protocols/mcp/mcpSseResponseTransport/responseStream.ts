import type { McpSseWriter } from "./mcpSseWriter.ts";

/** 一条已登记的响应流。 */
export interface ResponseStream {
  readonly write: McpSseWriter;
}
