import type { AcpAudioBlock } from "./acpAudioBlock.ts";
import type { AcpImageBlock } from "./acpImageBlock.ts";
import type { AcpResourceBlock } from "./acpResourceBlock.ts";
import type { AcpResourceLinkBlock } from "./acpResourceLinkBlock.ts";
import type { AcpTextBlock } from "./acpTextBlock.ts";

/** ACP 内容块（与 MCP 的 content block 兼容）。 */
export type AcpContentBlock =
  AcpTextBlock | AcpImageBlock | AcpAudioBlock | AcpResourceLinkBlock | AcpResourceBlock;
