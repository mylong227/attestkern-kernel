import type { McpResourceContent } from '../mcpProtocolTypes.ts';

/** 资源只能携带一种表示，二进制使用标准 base64。 */
export type McpResourceValue = (McpResourceContent & { readonly blob?: never }) | {
  readonly uri: string;
  readonly mimeType?: string;
  readonly blob: string;
  readonly text?: never;
};
