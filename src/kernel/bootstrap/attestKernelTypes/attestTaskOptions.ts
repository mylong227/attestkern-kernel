import type { AttestConfig } from '../../../contracts/ports/config/attestConfig.ts';
import type { ApprovalRequest } from '../../../contracts/ports/runtime/approval/approvalRequest.ts';
import type { ApprovalDecision } from '../../../contracts/ports/runtime/approval/approvalDecision.ts';
import type { SessionEvent } from '../../../contracts/ports/runtime/event/sessionEvent.ts';
import type { RuntimeTelemetryPort } from '../../../contracts/ports/runtime/runtimeTelemetry/runtimeTelemetryPort.ts';
import type { AttestKernelInput } from './attestKernelInput.ts';
import type { AttestKernelMcpOptions } from './attestKernelMcpOptions.ts';
import type { AttestKernelTelemetryOptions } from './attestKernelTelemetryOptions.ts';

/** 任务入口的可选项。只有显式启用的能力才能建立持久存储或监听端口。 */
export interface AttestTaskOptions extends Pick<AttestKernelInput, 'workspaceRoot' | 'maxSteps'> {
  readonly storage?: 'memory' | 'jsonl' | 'sqlite';
  readonly onEvent?: (event: Readonly<{
    source: 'live' | 'transient';
    sessionId: string;
    type: SessionEvent['type'] | 'text_delta' | 'stream_reset';
    seq?: number;
    text?: string;
  }>) => void;
  readonly onApproval?: (request: ApprovalRequest) =>
    ApprovalDecision | 'suspend' | Promise<ApprovalDecision | 'suspend'>;
  readonly policy?: Pick<Partial<AttestConfig>, 'maxSteps' | 'turnTokenBudget' | 'costBudgetUsd' | 'approvalSuspend'> &
    Pick<AttestKernelInput, 'minimumIsolation'> & { readonly requireAudit?: boolean };
  readonly features?: {
    readonly receipts?: boolean | { readonly persist?: boolean; readonly certificates?: boolean };
    readonly longTermMemory?: boolean;
    readonly selfVerify?: AttestConfig['selfVerify'];
    readonly workbench?: boolean;
    readonly mcpServe?: boolean;
    /** 遥测落盘：`true` 用工作区默认目录，对象指定 `dir` 或 `path`。外部投递器走 `integrations.telemetry`。 */
    readonly telemetry?: boolean | Pick<AttestKernelTelemetryOptions, 'dir' | 'path'>;
    /** MCP 客户端显式开关，须与 `integrations.mcpServers` 同时提供。连接器覆盖仍只在旧入口。 */
    readonly mcp?: boolean | Pick<AttestKernelMcpOptions, 'timeoutMs' | 'allowedServers'>;
  };
  readonly integrations?: Pick<Partial<AttestConfig>, 'model' | 'storage' | 'extraTools' | 'providerPresets' | 'mcpServers'> & {
    readonly authZenPolicy?: Pick<NonNullable<AttestConfig['authZenPolicy']>, 'decisionPort' | 'expectedPolicyHash' | 'organization'>;
    /** 只能由宿主根据已认证的身份设置。多租户必须同时提供独立工作目录。 */
    readonly tenantId?: string;
    /** 宿主自有隔离后端；实际隔离不达 `policy.minimumIsolation` 时由原组合约束拒绝。 */
    readonly sandbox?: AttestKernelInput['sandbox'];
    /** 宿主管理的遥测投递器，与 `features.telemetry` 互斥。 */
    readonly telemetry?: RuntimeTelemetryPort;
  };
}
