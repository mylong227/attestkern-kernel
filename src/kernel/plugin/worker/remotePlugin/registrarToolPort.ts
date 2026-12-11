import type { ToolPort } from '../../../../contracts/ports/tool/tool/toolPort.ts';
import type { ToolDefinition } from "../../../../contracts/ports/tool/tool/toolDefinition.ts";
import type { ToolHandler } from "../../../../contracts/ports/tool/toolHandler.ts";

/** 带注册能力的工具端口（与 `RegistryToolPort` 的结构子集一致）。 */
export type RegistrarToolPort = ToolPort & {
  register?: (definition: ToolDefinition, handler: ToolHandler) => void;
  unregister?: (name: string) => boolean;
};
