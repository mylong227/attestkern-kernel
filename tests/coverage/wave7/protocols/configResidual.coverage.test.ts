/**
 * wave7 / cov-x：配置装配残余分支（工具栈装饰器 / 自验证 / 审查模型构建失败）。
 *
 * 全部用 `ConfigFactory.build` 的真实装配路径（内存模型/存储/沙箱），临时工作区前缀
 * `attestkern-cov-x-`；审查模型失败面用「未知 adapter 类型」触发（不联网、不读凭据）。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, vi } from 'vitest';

import { AdapterCombinationGuard } from '../../../../src/embed.ts';
import type { AttestConfig } from '../../../../src/contracts/ports/config/attestConfig.ts';
import type { ToolCall } from '../../../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../../../src/contracts/ports/tool/tool/toolContext.ts';
import type { ToolPort } from '../../../../src/contracts/ports/tool/tool/toolPort.ts';
import { AutoApproval } from '../../../../src/kernel/adapters/approval/autoApproval.ts';
import { SilentEventPort } from '../../../../src/kernel/adapters/event/silentEventPort.ts';
import { MockModel } from '../../../../src/kernel/adapters/model/mockModel.ts';
import { PassthroughSandbox } from '../../../../src/kernel/adapters/sandbox/passthroughSandbox.ts';
import { MemoryStorage } from '../../../../src/kernel/adapters/storage/memoryStorage.ts';
import { BudgetModelAssembler } from '../../../../src/kernel/config/budgetModelAssembler.ts';
import { ConfigFactory } from '../../../../src/kernel/config/configFactory.ts';
import { ConfigBuilder } from '../../../../src/kernel/config/configBuilder.ts';
import { KernelEnv } from '../../../../src/kernel/config/kernelEnv.ts';
import { TOOL_NAMES } from '../../../../src/contracts/ports/tool/toolNames.ts';

const workspaceOf = (): string => mkdtempSync(join(tmpdir(), 'attestkern-cov-x-config-'));

const tools: ToolPort = {
  name: 'cov-x-config-tools',
  list: () => [{ name: 'echo', description: '回显', parameters: { type: 'object', properties: {} } }],
  execute: async (call) => ({ callId: call.id, ok: true, output: 'echo-ok' }),
};

const buildConfig = (workspaceRoot: string, overrides: Partial<AttestConfig> = {}) =>
  ConfigFactory.build({
    workspaceRoot,
    maxSteps: 1,
    model: new MockModel(),
    storage: new MemoryStorage(),
    events: new SilentEventPort(),
    approvals: new AutoApproval(),
    sandbox: new PassthroughSandbox(),
    riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
    tools,
    ...overrides,
  });

const context: ToolContext = { sessionId: 'cov-x-config', workspaceRoot: '.' };

test('ToolStackAssembler：capability 开启时注册元数据工具，toolCache 包装饰器、selfVerify 建策略', async () => {
  const workspace = workspaceOf();
  try {
    const built = buildConfig(workspace, {
      capability: { enabled: true },
      toolCache: { enabled: true, maxEntries: 3 },
      selfVerify: { enabled: true, command: 'node --version', timeoutMs: 5_000 },
    });
    assert.notEqual(built.capabilityStack, undefined);
    assert.ok(built.selfVerify !== undefined);
    const metadata = built.tools
      .list()
      .find((definition) => definition.name === TOOL_NAMES.capabilityMetadata);
    assert.notEqual(metadata, undefined);
    const result = await built.tools.execute(
      { id: 'cov-x-metadata', name: TOOL_NAMES.capabilityMetadata, arguments: {} } as ToolCall,
      context,
    );
    assert.equal(result.callId, 'cov-x-metadata');
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('ToolStackAssembler：宿主自备工具端口时仍追加 capability_metadata 只读装饰', async () => {
  const workspace = workspaceOf();
  try {
    const built = buildConfig(workspace, { capability: { enabled: true } });
    const names = built.tools.list().map((definition) => definition.name);
    assert.ok(names.includes('echo'), '宿主工具仍在清单里');
    assert.ok(names.includes(TOOL_NAMES.capabilityMetadata));
    const result = await built.tools.execute(
      { id: 'cov-x-metadata-host', name: TOOL_NAMES.capabilityMetadata, arguments: {} } as ToolCall,
      context,
    );
    assert.equal(result.callId, 'cov-x-metadata-host');
    const echoed = await built.tools.execute(
      { id: 'cov-x-echo', name: 'echo', arguments: {} } as ToolCall,
      context,
    );
    assert.equal(echoed.output, 'echo-ok', '宿主工具执行仍委托原端口');
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('ToolStackAssembler：无宿主工具端口时装配带装饰器/缓存/自验的完整工具栈', async () => {
  const workspace = workspaceOf();
  try {
    const built = ConfigFactory.build({
      workspaceRoot: workspace,
      maxSteps: 1,
      model: new MockModel(),
      storage: new MemoryStorage(),
      events: new SilentEventPort(),
      approvals: new AutoApproval(),
      sandbox: new PassthroughSandbox(),
      riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
      capability: { enabled: true },
      extraTools: [
        {
          definition: {
            name: 'cov_extra',
            description: '额外工具',
            parameters: { type: 'object', properties: {} },
          },
          handler: async (call: ToolCall) => ({ callId: call.id, ok: true, output: 'extra-ok' }),
        },
      ],
      toolCache: { enabled: true, maxEntries: 2 },
      selfVerify: { enabled: true, command: 'node --version', cooldownMs: 1, timeoutMs: 5_000 },
    });
    const names = built.tools.list().map((definition) => definition.name);
    assert.ok(names.includes('cov_extra'), 'extraTools 已注册');
    assert.ok(names.includes(TOOL_NAMES.capabilityMetadata), 'capability 元数据工具已注册');
    const metadata = await built.tools.execute(
      { id: 'cov-x-metadata-built', name: TOOL_NAMES.capabilityMetadata, arguments: {} } as ToolCall,
      context,
    );
    assert.equal(metadata.callId, 'cov-x-metadata-built');
    const extra = await built.tools.execute(
      { id: 'cov-x-extra', name: 'cov_extra', arguments: {} } as ToolCall,
      context,
    );
    assert.equal(extra.output, 'extra-ok');
    assert.notEqual(built.selfVerify, undefined);
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('ToolStackAssembler：toolCache 开启但未给 maxEntries 时用默认上限（不写死配置）', async () => {
  const workspace = workspaceOf();
  try {
    const built = ConfigFactory.build({
      workspaceRoot: workspace,
      maxSteps: 1,
      model: new MockModel(),
      storage: new MemoryStorage(),
      events: new SilentEventPort(),
      approvals: new AutoApproval(),
      sandbox: new PassthroughSandbox(),
      riskAcknowledgement: AdapterCombinationGuard.ACK_UNSAFE,
      capability: { enabled: true },
      toolCache: { enabled: true },
    });
    const names = built.tools.list().map((definition) => definition.name);
    assert.ok(names.includes(TOOL_NAMES.capabilityMetadata));
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }
});

test('BudgetModelAssembler：审查模型 adapter 构建失败时告警并回落主模型', () => {
  const model = new MockModel();
  const partial = {
    model,
    modelRouter: {
      entries: [{ model: 'cov-x-review-model', adapter: 'cov-x-unknown-adapter' }],
    },
  } as unknown as AttestConfig;
  const builder = new ConfigBuilder();
  vi.spyOn(builder, 'buildModel').mockReturnValue(model);
  const result = KernelEnv.withSnapshot({ ATTESTKERN_REVIEW_MODEL: 'cov-x-review-model' }, () =>
    BudgetModelAssembler.assemble(partial, builder),
  );
  assert.equal(result.reviewerModel, undefined);
  assert.equal(result.model, model);
});
