import type { LongTaskAgentInput } from "./longTaskAgentInput.ts";
import type { LongTaskAgentOutput } from "./longTaskAgentOutput.ts";

/** agent 运行器函数（注入点：测试用假 runner，生产用内核 Agent）。 */
export type LongTaskAgent = (input: LongTaskAgentInput) => Promise<LongTaskAgentOutput>;
