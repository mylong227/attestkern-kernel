/**
 * 0 覆盖清扫 · 顶层子路径入口桶。
 * 
 * 清单（`.tmp/cov-rows4.csv` 中 pct == 0）：
 * - `src/tools.ts`：6 个内置工具类再导出；
 * - `src/maintenance.ts`：维护能力再导出；
 * - `src/protocolsPublic.ts`：协议语义桶（ACP + MCP 再导出）。
 * 
 * 三个文件都只做再导出，静态 import 即覆盖其模块体；这里额外断言桶承诺的运行时符号确实在。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { ZeroModuleProbe, type ZeroModuleSpec } from './zeroModuleProbe.ts';
import * as msrc_tools_ts from '../../../../../src/tools.ts';
import * as msrc_maintenance_ts from '../../../../../src/maintenance.ts';
import * as msrc_protocols_public_ts from '../../../../../src/protocolsPublic.ts';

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
    namespace: msrc_protocols_public_ts,
    runtimeExports: ['AcpServer', 'ACP_PROTOCOL_VERSION', 'McpServer', 'McpStatelessClient', 'McpConnector'],
  },
];

test('0 覆盖清扫：顶层子路径入口桶可加载且导出面完整', () => {
  assert.equal(ZeroModuleProbe.assertAll(specs), true);
});
