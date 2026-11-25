import type { CapabilityStack } from "../../../../../contracts/ports/config/capabilityStack.ts";

/**
 * 取资产协议切片（由组合根注入：`ConfigFactory` 在装配工具集时把已装配的切片交给它）。
 * @returns 切片；`capability.enabled !== true` 时为 undefined
 */
export type CapabilityStackLikeProvider = () => CapabilityStack | undefined;
