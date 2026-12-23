import assert from 'node:assert/strict';
import { test } from 'vitest';
import { AttestError, ConfigFactory, ErrorCode, MemoryStorage, MockModel } from '../../src/index.ts';
import { MODULE_MANIFEST, SUBAGENT_MODULES } from '../../src/kernel/composition/moduleManifest.ts';
import { RuntimeStartupPorts } from '../../src/kernel/composition/runtimeStartupPorts.ts';

const configOf = () => ConfigFactory.build({
  workspaceRoot: process.cwd(), maxSteps: 1, model: new MockModel(), storage: new MemoryStorage(),
});

const rejected = (name: string) => (error: unknown): boolean =>
  error instanceof AttestError && error.code === ErrorCode.NOT_CONFIGURED && error.message.includes(name);

test('策略安全对每个实例新建策略服务，缺审批或沙箱时启动拒绝', () => {
  const config = configOf();
  const ports = new RuntimeStartupPorts();
  const first = ports.assemble(undefined, config);
  const second = ports.assemble(undefined, config);
  assert.notEqual(first.taintEvaluator, second.taintEvaluator);
  assert.equal(first.sandbox, config.sandbox);
  assert.equal(first.approvals, config.approvals);
  assert.throws(() => ports.assemble(undefined, { ...config, approvals: {} as never }), rejected('approvals'));
  assert.throws(() => ports.assemble(undefined, { ...config, sandbox: {} as never }), rejected('sandbox'));
});

test('工具端口保留宿主实例，声明了延迟列表时必须可调用', () => {
  const config = configOf();
  const ports = new RuntimeStartupPorts();
  assert.equal(ports.assemble(undefined, config).tools, config.tools);
  const tools = { name: 'custom', list: () => [], execute: config.tools.execute, listDirect: true as never };
  assert.throws(() => ports.assemble(undefined, { ...config, tools }), rejected('tools'));
});

test('存储可以只支持读写，声明原子追加时必须提供 append', () => {
  const config = configOf();
  const storage = { name: 'custom', load: async () => [], save: async () => undefined };
  const ports = new RuntimeStartupPorts();
  assert.equal(ports.assemble(undefined, { ...config, storage }).storage, storage);
  assert.throws(() => ports.assemble(undefined, { ...config, storage: { ...storage, atomicAppend: true } }), rejected('storage'));
});

test('上下文供给在无向量服务时仍可安装，拒绝残缺向量端口', () => {
  const config = configOf();
  const ports = new RuntimeStartupPorts();
  const first = ports.assemble(undefined, { ...config, embedding: undefined });
  assert.ok(first.retrievalContextSupplyFactory && first.repoMapInjectorFactory);
  assert.notEqual(first.retrievalContextSupplyFactory, ports.assemble(undefined, config).retrievalContextSupplyFactory);
  assert.throws(() => ports.assemble(undefined, { ...config, embedding: {} as never }), rejected('embedding'));
});

test('扩展钩子可选，声明后必须同时提供执行前后回调', () => {
  const config = configOf();
  const ports = new RuntimeStartupPorts();
  const hooks = { add: () => undefined, pre: async () => undefined, post: async () => undefined };
  assert.equal(ports.assemble(undefined, { ...config, hooks }).hooks, hooks);
  assert.equal(ports.assemble(undefined, { ...config, hooks: undefined }).hooks, undefined);
  assert.throws(() => ports.assemble(undefined, { ...config, hooks: { ...hooks, post: undefined as never } }), rejected('hooks'));
});

test('评测运维按实例计量，子代理不重复装配，已启用的模块不能缺失任一计量端口', () => {
  const config = configOf();
  const ports = new RuntimeStartupPorts();
  const first = ports.assemble(undefined, config);
  const other = ports.assemble(undefined, config);
  assert.notEqual(first.contextCacheReadout, other.contextCacheReadout);
  assert.notEqual(first.toolResultBudgetReadout, other.toolResultBudgetReadout);
  assert.equal(new RuntimeStartupPorts(SUBAGENT_MODULES).assemble(undefined, config).contextCacheReadout, undefined);
  const partial = MODULE_MANIFEST.map(item => item.id === 'evaluation-ops'
    ? { ...item, installer: () => ({ contextCacheReadout: first.contextCacheReadout }) } : item);
  assert.throws(() => new RuntimeStartupPorts(partial).assemble(undefined, config), rejected('toolResultBudgetReadout'));
});
