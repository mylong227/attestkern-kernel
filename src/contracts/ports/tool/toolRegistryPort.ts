import type { ToolDefinition } from './tool/toolDefinition.ts';
import type { ToolHandler } from './toolHandler.ts';

/**
 * 工具注册表端口：运行期**动态登记 / 注销**工具的能力面。
 *
 * 消费方：MCP 网关（把对端服务器工具注册进本端工具面）、组合根（挂 A2A 委托工具）等
 * 桥接装配层。与 {@link ToolPort}（只读消费面：list / call）分工——注册表是写面，
 * ToolPort 是读面；`RegistryToolPort` 同时实现两者。
 */
export interface ToolRegistryPort {
  /**
   * 注册一个工具；重名即抛错（fail-closed，不做静默覆盖）。
   * @param definition 工具定义（名称、描述与 JSON Schema 参数）。
   * @param handler 该工具的执行处理器。
   */
  register(definition: ToolDefinition, handler: ToolHandler): void;
  /**
   * 注销工具。
   * @param name 工具名。
   * @returns 是否确有该工具（false = 本就不存在）。
   */
  unregister(name: string): boolean;
}
