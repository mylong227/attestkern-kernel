import type { ToolGatePort } from '../../../contracts/ports/runtime/toolGatePort.ts';

/** MCP 桥只负责请求裁决和派发前的有效性复核。 */
export type ToolGateLike = Pick<ToolGatePort, 'gate' | 'assertCurrent'>;
