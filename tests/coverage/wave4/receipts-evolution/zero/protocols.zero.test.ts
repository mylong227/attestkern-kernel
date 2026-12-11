/**
 * 0 覆盖清扫 · `src/protocols/**`（9 个文件）。
 * 
 * - `acp/index.ts` 是带运行时常量的出口桶；
 * - 其余为 MCP 选项/上下文/句柄声明与 ACP 会话只读簿记形状。
 * 
 * `acp/index.ts` 额外断言协议常量与类确实导出。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { ZeroModuleProbe, type ZeroModuleSpec } from './zeroModuleProbe.ts';
import * as msrc_protocols_acp_index_ts from '../../../../../src/protocols/acp/index.ts';
import * as msrc_protocols_acp_acpSessionRegistry_acpSessionState_ts from '../../../../../src/protocols/acp/acpSessionRegistry/acpSessionState.ts';
import * as msrc_protocols_mcp_mcpAuthFlow_mcpAuthFlowOptions_ts from '../../../../../src/protocols/mcp/mcpAuthFlow/mcpAuthFlowOptions.ts';
import * as msrc_protocols_mcp_mcpConnector_mcpConnectorOptions_ts from '../../../../../src/protocols/mcp/mcpConnector/mcpConnectorOptions.ts';
import * as msrc_protocols_mcp_mcpHttpServer_mcpHttpServerOptions_ts from '../../../../../src/protocols/mcp/mcpHttpServer/mcpHttpServerOptions.ts';
import * as msrc_protocols_mcp_mcpRequestContext_parsedMcpRequestContext_ts from '../../../../../src/protocols/mcp/mcpRequestContext/parsedMcpRequestContext.ts';
import * as msrc_protocols_mcp_mcpServer_mcpDecorationDeps_ts from '../../../../../src/protocols/mcp/mcpServer/mcpDecorationDeps.ts';
import * as msrc_protocols_mcp_mcpStatelessRequestMeta_mcpStatelessMetaOptions_ts from '../../../../../src/protocols/mcp/mcpStatelessRequestMeta/mcpStatelessMetaOptions.ts';
import * as msrc_protocols_mcp_mcpStdioTransport_mcpStdioHandle_ts from '../../../../../src/protocols/mcp/mcpStdioTransport/mcpStdioHandle.ts';

const specs: readonly ZeroModuleSpec[] = [
  {
    modulePath: 'src/protocols/acp/index.ts',
    namespace: msrc_protocols_acp_index_ts,
    runtimeExports: ['ACP_PROTOCOL_VERSION', 'ACP_METHOD_INITIALIZE', 'AcpServer', 'AcpEventMapper'],
  },
  {
    modulePath: 'src/protocols/acp/acpSessionRegistry/acpSessionState.ts',
    namespace: msrc_protocols_acp_acpSessionRegistry_acpSessionState_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/protocols/mcp/mcpAuthFlow/mcpAuthFlowOptions.ts',
    namespace: msrc_protocols_mcp_mcpAuthFlow_mcpAuthFlowOptions_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/protocols/mcp/mcpConnector/mcpConnectorOptions.ts',
    namespace: msrc_protocols_mcp_mcpConnector_mcpConnectorOptions_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/protocols/mcp/mcpHttpServer/mcpHttpServerOptions.ts',
    namespace: msrc_protocols_mcp_mcpHttpServer_mcpHttpServerOptions_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/protocols/mcp/mcpRequestContext/parsedMcpRequestContext.ts',
    namespace: msrc_protocols_mcp_mcpRequestContext_parsedMcpRequestContext_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/protocols/mcp/mcpServer/mcpDecorationDeps.ts',
    namespace: msrc_protocols_mcp_mcpServer_mcpDecorationDeps_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/protocols/mcp/mcpStatelessRequestMeta/mcpStatelessMetaOptions.ts',
    namespace: msrc_protocols_mcp_mcpStatelessRequestMeta_mcpStatelessMetaOptions_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/protocols/mcp/mcpStdioTransport/mcpStdioHandle.ts',
    namespace: msrc_protocols_mcp_mcpStdioTransport_mcpStdioHandle_ts,
    runtimeExports: [],
  },
];

test('0 覆盖清扫 · protocols：9 个声明文件可加载，ACP 出口桶导出面完整', () => {
  assert.equal(ZeroModuleProbe.assertAll(specs), true);
});
