import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'vitest';

import { AttestKernel, ConfigFactory, MemoryStorage, MockModel, RuleApproval, SilentEventPort } from '../../../src/index.ts';
import { eventFactory } from '../../../src/kernel/composition/eventFactory.ts';
import { ConfigError } from '../../../src/kernel/config/configError.ts';
import { KernelEnv } from '../../../src/kernel/config/kernelEnv.ts';
import { ENV } from '../../../src/contracts/ports/config/envName.ts';

const roots: string[] = [];
const workspace = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'config-consumer-'));
  roots.push(root);
  return root;
};

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true, maxRetries: 5 });
});

test('缺凭据的路由使用宿主提供的 unconfiguredModel，未提供时拒绝装配', () => {
  const input = {
    workspaceRoot: workspace(), storage: new MemoryStorage(), maxSteps: 2, model: new MockModel(),
    modelRouter: { strategy: 'by-role' as const, entries: [{ adapter: 'openai' as const, model: 'offline' }] },
  };
  KernelEnv.withSnapshot({}, () => {
    assert.throws(() => ConfigFactory.build(input), /缺少凭据/u);
    const missing: string[] = [];
    ConfigFactory.build({
      ...input,
      unconfiguredModel: (info) => {
        missing.push(info.model);
        return new MockModel();
      },
    });
    // 主路由和子代理各自装配模型，二者都需要占位端口。
    assert.deepEqual(missing, ['offline', 'offline']);
  });
});

test('spillMaxInlineBytes 按 UTF-8 字节决定是否外溢，显式设置覆盖读文件特例', async () => {
  const config = ConfigFactory.build({
    workspaceRoot: workspace(), storage: new MemoryStorage(), maxSteps: 1, model: new MockModel(),
    spillMaxInlineBytes: 6, spillPreviewBytes: 2,
  });
  const inline = { callId: 'a', ok: true, output: '中文' };
  const over = { ...inline, output: '中文x' };
  assert.deepEqual(await config.spiller.apply('read_file', inline, 's'), inline);
  const result = await config.spiller.apply('read_file', over, 's');
  assert.ok(result.ok);
  assert.match(result.output ?? '', /spill_read/u);
});

test('memoryConsolidateMaxFacts 限制单次固化的事实数', async () => {
  for (const limit of [1, 2]) {
    const config = ConfigFactory.build({
      workspaceRoot: workspace(), storage: new MemoryStorage(), maxSteps: 1,
      model: { name: 'facts', generate: async () => ({ text: '["用户偏好使用中文回答","项目需要支持离线模式"]' }) },
      memoryConsolidate: true, memoryConsolidateMaxFacts: limit,
    });
    assert.ok(config.memoryExtractor);
    assert.equal(await config.memoryExtractor.consolidate([eventFactory.user('s', '保存项目要求')], 's'), limit);
  }
});

test('真实委派使用父级策略文件和同一份能力台账，另一宿主保持独立', async () => {
  const workspaceRoot = workspace();
  const path = join(workspaceRoot, 'policy.json');
  writeFileSync(path, JSON.stringify({
    version: 1, defaultAction: 'allow',
    rules: [{ source: 'untrusted-content', sinks: ['write_file'], action: 'deny' }],
  }));
  let calls = 0;
  const capflow = { mode: 'enforce' as const, policyPath: 'policy.json' };
  const kernel = await AttestKernel.create({
    workspaceRoot, storage: new MemoryStorage(), receipts: false, telemetry: false,
    approvals: new RuleApproval({ rules: [{ toolName: 'list_dir', decision: 'allow' }] }),
    config: { capflow, longTermMemoryScope: '  tenant-a  ', events: new SilentEventPort(), modelRetry: false },
    model: {
      name: 'list-once',
      generate: async () => ++calls === 1
        ? { toolCalls: [{ id: 'list', name: 'list_dir', arguments: { path: '.' } }] }
        : { text: 'Directory listing' },
    },
  });
  try {
    const other = ConfigFactory.build({
      workspaceRoot, capflow, storage: new MemoryStorage(), model: new MockModel(), maxSteps: 3,
    });
    const parent = kernel.config.capflowAssessor;
    const sink = { name: 'write_file' };
    assert.equal(kernel.config.longTermMemoryScope, 'tenant-a');
    kernel.config.longTermMemory.remember({
      id: 'scoped', text: 'workspace preference', source: 'tool', importance: 3,
      sessionId: 'parent', createdAt: '2026-12-24T00:00:00.000Z',
    });
    assert.equal(kernel.config.longTermMemory.get('scoped')?.scopeId, 'tenant-a');
    assert.equal(kernel.config.capflow?.policyPath, path);
    assert.ok(Object.isFrozen(kernel.config.capflow));
    assert.equal(capflow.policyPath, 'policy.json');
    assert.ok(parent);
    assert.equal(parent.assess(sink).blocked, false);
    rmSync(path);
    const result = await kernel.runtime.tools.execute(
      { id: 'delegate', name: 'subagent', arguments: { task: 'List workspace files.' } },
      { workspaceRoot, sessionId: 'parent' },
    );
    assert.ok(result.ok, JSON.stringify(result));
    assert.equal(parent.assess(sink).blocked, true);
    assert.equal(other.capflowAssessor?.assess(sink).blocked, false);
  } finally {
    await kernel.close();
  }
});

test('关闭 CapFlow 仍限制相对路径，未配置的策略文件无需读取，空记忆作用域不能启动', () => {
  const input = { workspaceRoot: workspace(), storage: new MemoryStorage(), model: new MockModel(), maxSteps: 3 };
  const off = { mode: 'off' as const, policyPath: 'not-loaded.json' };
  assert.equal(ConfigFactory.build({ ...input, capflow: off }).capflowAssessor, undefined);
  assert.throws(() => ConfigFactory.build({ ...input, capflow: { ...off, policyPath: '../escape.json' } }), {
    code: 'CONFIG_ERROR', message: /capflow\.policyPath/u,
  });
  assert.throws(() => ConfigFactory.build({ ...input, longTermMemoryScope: '  ' }), {
    code: 'CONFIG_ERROR', message: /longTermMemoryScope/u,
  });
});

test('子任务执行遵守 subagentMaxSteps，父任务步数不变', async () => {
  for (const limit of [1, 2]) {
    let calls = 0;
    const workspaceRoot = workspace();
    const kernel = await AttestKernel.create({
      workspaceRoot, storage: new MemoryStorage(), maxSteps: 5, receipts: false, telemetry: false,
      approvals: new RuleApproval({ rules: [{ toolName: 'list_dir', decision: 'allow' }] }),
      config: { events: new SilentEventPort(), subagentMaxSteps: limit, modelRetry: false },
      model: {
        name: 'child',
        generate: async () => ++calls === 1
          ? { toolCalls: [{ id: 'list', name: 'list_dir', arguments: { path: '.' } }] }
          : { text: 'Directory listing' },
      },
    });
    try {
      const result = await kernel.runtime.tools.execute(
        { id: 'delegate', name: 'subagent', arguments: { task: 'List workspace files.' } },
        { workspaceRoot, sessionId: 'parent' },
      );
      // 达到步数上限时仍会请求收尾摘要。用委派结果判断能否执行第二步。
      assert.equal(calls, 2);
      assert.equal(result.ok, limit === 2, JSON.stringify(result));
      if (limit === 1) assert.match(result.error ?? '', /步数|上限|未完成/u);
      else assert.match(result.output ?? '', /2 步.*\nDirectory listing/su);
      assert.equal(kernel.config.maxSteps, 5);
    } finally {
      await kernel.close();
    }
  }
});

test('storageAdapter 接收合法环境配置并拒绝未知存储类型', () => {
  for (const storageAdapter of ['memory', 'jsonl', 'sqlite']) {
    const config = KernelEnv.withSnapshot({ [ENV.storageAdapter]: storageAdapter }, () => ConfigError.readEnvConfig());
    assert.equal(config.storageAdapter, storageAdapter);
    ConfigError.validateConfig(config);
  }
  assert.throws(() => KernelEnv.withSnapshot({ [ENV.storageAdapter]: 'unknown' }, () =>
    ConfigError.validateConfig(ConfigError.readEnvConfig())), { code: 'CONFIG_ERROR' });
});
