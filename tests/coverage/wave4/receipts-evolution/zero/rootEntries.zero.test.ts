/**
 * 0 覆盖清扫 · 顶层子路径入口桶。
 * 
 * 清单（`.tmp/cov-rows4.csv` 中 pct == 0）：
 * - `src/tools.ts`：6 个内置工具类再导出；
 * - `src/maintenance.ts`：维护能力再导出；
 * - `src/protocolsPublic.ts`：ACP、MCP 和 A2A 的兼容入口。
 * 
 * 三个文件都只做再导出，静态 import 即覆盖其模块体；这里额外断言桶承诺的运行时符号确实在。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { ZeroModuleProbe, type ZeroModuleSpec } from './zeroModuleProbe.ts';
import * as msrc_tools_ts from '../../../../../src/tools.ts';
import * as msrc_maintenance_ts from '../../../../../src/maintenance.ts';
import * as protocols from '../../../../../src/protocolsPublic.ts';
import * as mcp from '../../../../../src/mcp.ts';
import { A2aCardVerifier, A2aProtocol } from '../../../../../src/embed.ts';

const specs: readonly ZeroModuleSpec[] = [
  {
    modulePath: 'src/tools.ts',
    namespace: msrc_tools_ts,
    runtimeExports: ['ShellTool', 'ReadFileTool', 'WriteFileTool', 'EditFileTool', 'GlobTool', 'GrepTool'],
  },
  {
    modulePath: 'src/maintenance.ts',
    namespace: msrc_maintenance_ts,
    runtimeExports: ['SessionStorageLocation', 'SessionGc', 'TmpSweep', 'ServeInstance', 'MaintenanceRunner'],
  },
  {
    modulePath: 'src/protocolsPublic.ts',
    namespace: protocols,
    runtimeExports: ['AcpServer', 'ACP_PROTOCOL_VERSION', 'McpServer', 'McpStatelessClient', 'McpConnector'],
  },
];

test('0 覆盖清扫：顶层子路径入口桶可加载且导出面完整', () => {
  assert.equal(ZeroModuleProbe.assertAll(specs), true);
});

test('/protocols 与 /mcp、/embed 共享原有协议实现', () => {
  assert.equal(protocols.McpProtocol, mcp.McpProtocol);
  assert.equal(protocols.McpApprovalInputHandler, mcp.McpApprovalInputHandler);
  assert.equal(protocols.McpAskUserInputHandler, mcp.McpAskUserInputHandler);
  assert.equal(protocols.McpCompositeInputHandler, mcp.McpCompositeInputHandler);
  assert.equal(protocols.McpTaskLoop, mcp.McpTaskLoop);
  assert.equal(protocols.McpMrtrResumeBridge, mcp.McpMrtrResumeBridge);
  assert.equal(protocols.A2aProtocol, A2aProtocol);
  assert.equal(protocols.A2aCardVerifier, A2aCardVerifier);
  assert.deepEqual(protocols.mcpProtocol.text('hello'), { type: 'text', text: 'hello' });
});
