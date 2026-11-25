import type { AcpMessageChunkUpdate } from "./acpMessageChunkUpdate.ts";
import type { AcpPlanUpdate } from "./acpPlanUpdate.ts";
import type { AcpToolCallStartUpdate } from "./acpToolCallStartUpdate.ts";
import type { AcpToolCallUpdateUpdate } from "./acpToolCallUpdateUpdate.ts";

/** session/update 通知的 payload。 */
export type AcpSessionUpdate =
  AcpMessageChunkUpdate | AcpToolCallStartUpdate | AcpToolCallUpdateUpdate | AcpPlanUpdate;
