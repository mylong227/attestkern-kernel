import { KernelEnv } from '../../kernel/protocolsSupport.ts';
import { ENV } from '../../contracts/ports/config/envName.ts';
import { McpProtocol } from './mcpProtocol.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';
import type { McpProtocolChoice } from "./mcpProtocolNegotiator/mcpProtocolChoice.ts";
export type { McpProtocolChoice } from "./mcpProtocolNegotiator/mcpProtocolChoice.ts";

/**
 * MCP 2026-07-28 协议准入：缺省即最新版，旧配置及旧服务端明确拒绝。
 */
export class McpProtocolNegotiator {
  /** v2 选择值（与 `McpProtocol.PROTOCOL_VERSION_V2` 同源）。 */
  public static readonly V2 = McpProtocol.PROTOCOL_VERSION_V2;

  /**
   * 从环境变量选择协议栈。
   * @param env 环境变量（测试可注入）。
   * @returns 唯一的无状态协议选择。
   */
  public static select(env: NodeJS.ProcessEnv = KernelEnv.current()): McpProtocolChoice {
    const raw = env[ENV.mcpProtocol]?.trim();
    if (raw === undefined || raw === '' || raw === McpProtocolNegotiator.V2) return 'stateless-v2';
    throw new AttestError(ErrorCode.CONFIG_ERROR, 'ATTESTKERN_MCP_PROTOCOL 仅支持 2026-07-28，不再支持旧协议回退');
  }

  /**
   * 该协议版本是否被支持。
   * @param version 版本号。
   * @returns 支持时为 true。
   */
  public static supports(version: string): boolean {
    return version === McpProtocol.PROTOCOL_VERSION_V2;
  }
}
