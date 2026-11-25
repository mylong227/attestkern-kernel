import type { AgentSessionFinish } from "../agentSessionRuntime.ts";

/** 回合收尾结果（透传 `AgentSessionRuntime.finish` 的落盘口径）。 */
export type TurnFinalizeResult = AgentSessionFinish | undefined;
