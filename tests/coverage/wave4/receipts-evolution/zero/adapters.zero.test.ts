/**
 * 0 覆盖清扫 · `src/kernel/adapters/**`（11 个文件）。
 * 
 * 都是「注入点形状」文件（Options / Deps / Report / Stats / 工厂函数类型），
 * 没有任何可调用逻辑：运行时加载即覆盖，导出面应只剩类型。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { ZeroModuleProbe, type ZeroModuleSpec } from './zeroModuleProbe.ts';
import * as msrc_kernel_adapters_approval_ruleApproval_ruleApprovalOptions_ts from '../../../../../src/kernel/adapters/approval/ruleApproval/ruleApprovalOptions.ts';
import * as msrc_kernel_adapters_browser_browserSession_browserSessionOptions_ts from '../../../../../src/kernel/adapters/browser/browserSession/browserSessionOptions.ts';
import * as msrc_kernel_adapters_mcp_mcpServersBridge_mcpServersBridgeReport_ts from '../../../../../src/kernel/adapters/mcp/mcpServersBridge/mcpServersBridgeReport.ts';
import * as msrc_kernel_adapters_mcp_mcpServeRunner_fallbackGate_ts from '../../../../../src/kernel/adapters/mcp/mcpServeRunner/fallbackGate.ts';
import * as msrc_kernel_adapters_mcp_mcpServeRunner_mcpServeDeps_ts from '../../../../../src/kernel/adapters/mcp/mcpServeRunner/mcpServeDeps.ts';
import * as msrc_kernel_adapters_mcp_mcpServeRunner_mcpServeOptions_ts from '../../../../../src/kernel/adapters/mcp/mcpServeRunner/mcpServeOptions.ts';
import * as msrc_kernel_adapters_mcp_mcpServeRunner_sdkMcpServerFactory_ts from '../../../../../src/kernel/adapters/mcp/mcpServeRunner/sdkMcpServerFactory.ts';
import * as msrc_kernel_adapters_mcp_sdkMcpServerAdapter_inMemoryPair_ts from '../../../../../src/kernel/adapters/mcp/sdkMcpServerAdapter/inMemoryPair.ts';
import * as msrc_kernel_adapters_tool_browser_browserActTool_browserActToolOptions_ts from '../../../../../src/kernel/adapters/tool/browser/browserActTool/browserActToolOptions.ts';
import * as msrc_kernel_adapters_tool_fs_patchCandidatesTool_patchCandidatesToolOptions_ts from '../../../../../src/kernel/adapters/tool/fs/patchCandidatesTool/patchCandidatesToolOptions.ts';
import * as msrc_kernel_adapters_tool_fs_workspaceFileCoordinator_workspaceFileCoordinatorStats_ts from '../../../../../src/kernel/adapters/tool/fs/workspaceFileCoordinator/workspaceFileCoordinatorStats.ts';

const specs: readonly ZeroModuleSpec[] = [
  {
    modulePath: 'src/kernel/adapters/approval/ruleApproval/ruleApprovalOptions.ts',
    namespace: msrc_kernel_adapters_approval_ruleApproval_ruleApprovalOptions_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/adapters/browser/browserSession/browserSessionOptions.ts',
    namespace: msrc_kernel_adapters_browser_browserSession_browserSessionOptions_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/adapters/mcp/mcpServersBridge/mcpServersBridgeReport.ts',
    namespace: msrc_kernel_adapters_mcp_mcpServersBridge_mcpServersBridgeReport_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/adapters/mcp/mcpServeRunner/fallbackGate.ts',
    namespace: msrc_kernel_adapters_mcp_mcpServeRunner_fallbackGate_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/adapters/mcp/mcpServeRunner/mcpServeDeps.ts',
    namespace: msrc_kernel_adapters_mcp_mcpServeRunner_mcpServeDeps_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/adapters/mcp/mcpServeRunner/mcpServeOptions.ts',
    namespace: msrc_kernel_adapters_mcp_mcpServeRunner_mcpServeOptions_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/adapters/mcp/mcpServeRunner/sdkMcpServerFactory.ts',
    namespace: msrc_kernel_adapters_mcp_mcpServeRunner_sdkMcpServerFactory_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/adapters/mcp/sdkMcpServerAdapter/inMemoryPair.ts',
    namespace: msrc_kernel_adapters_mcp_sdkMcpServerAdapter_inMemoryPair_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/adapters/tool/browser/browserActTool/browserActToolOptions.ts',
    namespace: msrc_kernel_adapters_tool_browser_browserActTool_browserActToolOptions_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/adapters/tool/fs/patchCandidatesTool/patchCandidatesToolOptions.ts',
    namespace: msrc_kernel_adapters_tool_fs_patchCandidatesTool_patchCandidatesToolOptions_ts,
    runtimeExports: [],
  },
  {
    modulePath: 'src/kernel/adapters/tool/fs/workspaceFileCoordinator/workspaceFileCoordinatorStats.ts',
    namespace: msrc_kernel_adapters_tool_fs_workspaceFileCoordinator_workspaceFileCoordinatorStats_ts,
    runtimeExports: [],
  },
];

test('0 覆盖清扫 · adapters：11 个注入点形状文件可运行时加载且只有类型导出', () => {
  assert.equal(ZeroModuleProbe.assertAll(specs), true);
});
