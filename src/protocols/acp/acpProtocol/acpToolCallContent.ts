import type { AcpContentBlock } from "./acpContentBlock.ts";

/** 工具调用产出的内容。 */
export type AcpToolCallContent =
  | { readonly type: 'content'; readonly content: AcpContentBlock }
  | {
      readonly type: 'diff';
      readonly path: string;
      readonly oldText?: string | null;
      readonly newText: string;
    }
  | { readonly type: 'terminal'; readonly terminalId: string };
