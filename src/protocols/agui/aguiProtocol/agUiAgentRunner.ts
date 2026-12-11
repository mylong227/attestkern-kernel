import type { SessionEvent } from '../../../contracts/ports/runtime/event/sessionEvent.ts';
import type { AgUiRunInput } from "./agUiRunInput.ts";

/** Agent 运行器：把一次 run 映射为 AttestKernel 会话事件流（可被 AbortSignal 中止）。 */
export type AgUiAgentRunner = (
  input: AgUiRunInput,
  signal: AbortSignal,
) => AsyncIterable<SessionEvent>;
