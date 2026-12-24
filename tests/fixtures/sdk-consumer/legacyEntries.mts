import assert from 'node:assert/strict';
import {
  AttestError, ConfigFactory, DenyApproval, JsonlStorage, MemoryStorage,
  MockModel, PassthroughSandbox, SilentEventPort,
  type AgentResult, type ApprovalPort, type ModelPort, type ResolvedConfig, type StoragePort, type ToolPort,
} from '@attestkern/kernel';
import * as adapters from '@attestkern/kernel/adapters';
import * as contracts from '@attestkern/kernel/contracts';
import {
  A2aCardVerifier, A2aProtocol, WorkflowRunner,
  type A2aAgentCard, type WorkflowRunnerOptions, type WorkflowStepBinding,
} from '@attestkern/kernel/embed';
import { CheckpointManager, GitWorkspaceSnapshot, type CheckpointMeta } from '@attestkern/kernel/maintenance';
import {
  McpApprovalInputHandler, McpAskUserInputHandler, McpCompositeInputHandler,
  McpMrtrResumeBridge, McpProtocol, McpTaskLoop, type McpTaskRecord,
} from '@attestkern/kernel/mcp';
import * as protocols from '@attestkern/kernel/protocols';
import { Ed25519AgentIdentity } from '@attestkern/kernel/receipts';
import * as runtime from '@attestkern/kernel/runtime';

// 每组类型必须能双向赋值，包括从公开参数或结果推导的类型。
type Same<A, B> = [A, B] extends [B, A] ? true : false;
type Check<T extends true> = T;
export type MigrationChecks = [
  Check<Same<contracts.ModelPort, ModelPort>>,
  Check<Same<contracts.ToolPort, ToolPort>>,
  Check<Same<contracts.ApprovalPort, ApprovalPort>>,
  Check<Same<contracts.StoragePort, StoragePort>>,
  Check<Same<contracts.MemoryExtractorPort, NonNullable<ResolvedConfig['memoryExtractor']>>>,
  Check<Same<contracts.PendingRequest, NonNullable<AgentResult['pendingRequests']>[number]>>,
  Check<Same<contracts.McpInputRequest, Parameters<McpMrtrResumeBridge['resolve']>[0][number]>>,
  Check<Same<contracts.McpTaskRecord, McpTaskRecord>>,
  Check<Same<protocols.A2aAgentCard, A2aAgentCard>>,
  Check<Same<runtime.CheckpointMeta, CheckpointMeta>>,
  Check<Same<runtime.WorkflowRunnerOptions, WorkflowRunnerOptions>>,
  Check<Same<runtime.WorkflowStepBinding, WorkflowStepBinding>>,
  Check<typeof runtime.StepRunner extends new (input: runtime.StepRunnerDeps) => runtime.StepRunner ? true : false>,
];

assert.equal(adapters.JsonlStorage, JsonlStorage);
assert.equal(adapters.MemoryStorage, MemoryStorage);
assert.equal(adapters.MockModel, MockModel);
assert.equal(adapters.SilentEventPort, SilentEventPort);
assert.equal(contracts.AttestError, AttestError);
assert.equal(adapters.Ed25519AgentIdentity, Ed25519AgentIdentity);
assert.equal(adapters.GitWorkspaceSnapshot, GitWorkspaceSnapshot);
assert.equal(runtime.CheckpointManager, CheckpointManager);
assert.equal(protocols.A2aCardVerifier, A2aCardVerifier);
assert.equal(protocols.A2aProtocol, A2aProtocol);
assert.equal(protocols.McpApprovalInputHandler, McpApprovalInputHandler);
assert.equal(protocols.McpAskUserInputHandler, McpAskUserInputHandler);
assert.equal(protocols.McpCompositeInputHandler, McpCompositeInputHandler);
assert.equal(protocols.McpMrtrResumeBridge, McpMrtrResumeBridge);
assert.equal(protocols.McpProtocol, McpProtocol);
assert.equal(protocols.McpTaskLoop, McpTaskLoop);

// 宿主只换导入路径。省略 bindStep 才能验证入口是否装配了默认子任务运行时。
const config = ConfigFactory.build({
  workspaceRoot: process.cwd(),
  maxSteps: 4,
  model: { name: 'migration', generate: async () => ({ text: 'reply' }) },
  storage: new MemoryStorage(),
  events: new SilentEventPort(),
  approvals: new DenyApproval(),
  sandbox: new PassthroughSandbox(),
});
const ports = { ...config, native: undefined, authZenPolicy: config.authZenEvaluator };
const definition = { name: 'migration', steps: [{ id: 'reply', prompt: 'hello', tools: [] }] };
const legacy = await new runtime.WorkflowRunner(ports).run(definition);
assert.equal(legacy.ok, true, legacy.steps[0]?.error);
const current = await new WorkflowRunner(ports).run(definition);
assert.equal(current.ok, true, current.steps[0]?.error);
assert.equal(legacy.steps[0]?.output, 'reply');
assert.equal(current.steps[0]?.output, legacy.steps[0]?.output);
process.stdout.write(JSON.stringify({ status: current.steps[0]?.status }));
