/**
 * 阶段 3 步骤 3.1：模块清单组合器判据——清单是静态 typed 数据，
 * 组合根在启动期 fail-closed 校验（重复/缺失/环/错误 token/未知配置键），
 * 按依赖拓扑序安装并把冻结的 ModuleContext 交给各 installer。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { z } from 'zod';

import { AttestError, ErrorCode } from '../../src/contracts/errors/attestError.ts';
import type { ModuleContext } from '../../src/contracts/ports/composition/moduleContext.ts';
import type { ServiceKeyLike } from '../../src/contracts/ports/runtime/serviceKeyLike.ts';
import { ServiceKey } from '../../src/contracts/ports/composition/serviceKey.ts';
import { ConfigSlice } from '../../src/kernel/config/schema/configSlice.ts';
import { ModuleComposer } from '../../src/kernel/composition/moduleComposer.ts';
import type { ModuleContribution } from '../../src/kernel/composition/moduleContribution.ts';
import { MODULE_MANIFEST, MANIFEST_SLICES } from '../../src/kernel/composition/moduleManifest.ts';
import { ConfigComposer } from '../../src/kernel/composition/configComposer.ts';
import { RuntimeStartupPorts } from '../../src/kernel/composition/runtimeStartupPorts.ts';
import { RuntimeResources } from '../../src/kernel/composition/runtimeResources.ts';
import { ConfigFactory, MemoryStorage, MockModel } from '../../src/index.ts';
import { modulePortKeys, ServiceKeys } from '../../src/contracts/ports/composition/serviceKeys.ts';

interface Fixture {
  readonly knownPorts: ReadonlyArray<ServiceKeyLike<unknown>>;
  readonly knownSlices: ReadonlyArray<ConfigSlice<z.ZodType>>;
  readonly modelPort: ServiceKey<number>;
  readonly toolsPort: ServiceKey<string>;
  readonly sliceA: ConfigSlice<z.ZodType>;
  readonly sliceB: ConfigSlice<z.ZodType>;
}

const fixture = (): Fixture => {
  const modelPort = new ServiceKey<number>('port.model');
  const toolsPort = new ServiceKey<string>('port.tools');
  const sliceA = new ConfigSlice('sliceA', 'model-access', z.object({ a: z.number() }), [], []);
  const sliceB = new ConfigSlice('sliceB', 'tools', z.object({ b: z.string() }), [], []);
  return {
    knownPorts: [modelPort, toolsPort],
    knownSlices: [sliceA, sliceB],
    modelPort,
    toolsPort,
    sliceA,
    sliceB,
  };
};

const moduleOf = (
  id: string,
  patch: Partial<ModuleContribution> = {},
): ModuleContribution => ({
  id,
  requires: [],
  configSlices: [],
  requiredPorts: [],
  optionalPorts: [],
  ...patch,
});

const composerOf = (
  fx: Fixture,
  manifest: ReadonlyArray<ModuleContribution>,
): ModuleComposer => new ModuleComposer(manifest, fx.knownPorts, fx.knownSlices);

const codeOf = (fn: () => void): string => {
  try {
    fn();
  } catch (error: unknown) {
    assert.ok(error instanceof AttestError, '应抛 AttestError');
    return error.code;
  }
  assert.fail('期望 fail-closed，实际未抛错');
};

test('合法清单：结构校验通过，拓扑序为依赖在前、同层按声明序', () => {
  const fx = fixture();
  const manifest = [
    moduleOf('consumer', { requires: ['producer'], configSlices: [fx.sliceB] }),
    moduleOf('producer', { configSlices: [fx.sliceA], requiredPorts: [fx.modelPort] }),
    moduleOf('standalone', { optionalPorts: [fx.toolsPort] }),
  ];
  const composer = composerOf(fx, manifest);
  composer.validate();
  assert.deepEqual(composer.installOrder(), ['producer', 'standalone', 'consumer']);
});

test('安装：按拓扑序调用 installer，且都收到同一冻结 ModuleContext', () => {
  const fx = fixture();
  const calls: string[] = [];
  const contexts: ModuleContext[] = [];
  const manifest = [
    moduleOf('consumer', {
      requires: ['producer'],
      installer: (ctx) => {
        calls.push('consumer');
        contexts.push(ctx);
      },
    }),
    moduleOf('producer', {
      installer: (ctx) => {
        calls.push('producer');
        contexts.push(ctx);
      },
    }),
  ];
  const composer = composerOf(fx, manifest);
  const portOf = <T>(token: ServiceKeyLike<T>): T => ({ 'port.model': 7, 'port.tools': 'x' })[token.name] as T;
  const config = Object.freeze({ sliceA: Object.freeze({ a: 1 }) });
  const ctx = composer.install(config, portOf);
  assert.deepEqual(calls, ['producer', 'consumer']);
  assert.equal(Object.isFrozen(ctx), true);
  assert.equal(ctx.config, config);
  assert.equal(ctx.port(fx.modelPort), 7);
  assert.equal(contexts[0], ctx);
  assert.equal(contexts[1], ctx);
});

test('fail-closed：重复模块 id → ALREADY_EXISTS', () => {
  const fx = fixture();
  assert.equal(
    codeOf(() => composerOf(fx, [moduleOf('dup'), moduleOf('dup')]).validate()),
    ErrorCode.ALREADY_EXISTS,
  );
});

test('fail-closed：缺失依赖 → NOT_CONFIGURED', () => {
  const fx = fixture();
  assert.equal(
    codeOf(() => composerOf(fx, [moduleOf('a', { requires: ['ghost'] })]).validate()),
    ErrorCode.NOT_CONFIGURED,
  );
});

test('fail-closed：依赖环 → CONFIG_ERROR', () => {
  const fx = fixture();
  assert.equal(
    codeOf(() =>
      composerOf(fx, [
        moduleOf('a', { requires: ['b'] }),
        moduleOf('b', { requires: ['a'] }),
      ]).validate(),
    ),
    ErrorCode.CONFIG_ERROR,
  );
});

test('fail-closed：错误/未注册端口 token → NOT_CONFIGURED', () => {
  const fx = fixture();
  const ghost = new ServiceKey<number>('port.ghost');
  assert.equal(
    codeOf(() => composerOf(fx, [moduleOf('a', { requiredPorts: [ghost] })]).validate()),
    ErrorCode.NOT_CONFIGURED,
  );
  assert.equal(
    codeOf(() => composerOf(fx, [moduleOf('a', { optionalPorts: [ghost] })]).validate()),
    ErrorCode.NOT_CONFIGURED,
  );
});

test('fail-closed：未知配置切片 → CONFIG_ERROR；重复归属 → ALREADY_EXISTS', () => {
  const fx = fixture();
  const ghostSlice = new ConfigSlice('ghost', 'x', z.object({}), [], []);
  assert.equal(
    codeOf(() => composerOf(fx, [moduleOf('a', { configSlices: [ghostSlice] })]).validate()),
    ErrorCode.CONFIG_ERROR,
  );
  assert.equal(
    codeOf(() =>
      composerOf(fx, [
        moduleOf('a', { configSlices: [fx.sliceA] }),
        moduleOf('b', { configSlices: [fx.sliceA] }),
      ]).validate(),
    ),
    ErrorCode.ALREADY_EXISTS,
  );
});

test('fail-closed：模块内重复端口声明（含既必需又可选）→ ALREADY_EXISTS', () => {
  const fx = fixture();
  assert.equal(
    codeOf(() =>
      composerOf(fx, [moduleOf('a', { requiredPorts: [fx.modelPort, fx.modelPort] })]).validate(),
    ),
    ErrorCode.ALREADY_EXISTS,
  );
  assert.equal(
    codeOf(() =>
      composerOf(fx, [
        moduleOf('a', { requiredPorts: [fx.modelPort], optionalPorts: [fx.modelPort] }),
      ]).validate(),
    ),
    ErrorCode.ALREADY_EXISTS,
  );
});

test('真实清单：MODULE_MANIFEST 校验通过（组合根接线不破坏启动）', () => {
  const composer = new ModuleComposer(MODULE_MANIFEST, modulePortKeys, MANIFEST_SLICES);
  composer.validate();
  assert.ok(composer.installOrder().length >= 2);
});

test('同名伪造令牌、重复注册或重复依赖在安装前拒绝', () => {
  const fx = fixture();
  const impostor = new ServiceKey<string>(fx.modelPort.name);
  assert.equal(codeOf(() => composerOf(fx, [moduleOf('fake', { requiredPorts: [impostor] })]).validate()), ErrorCode.NOT_CONFIGURED);
  assert.equal(codeOf(() => new ModuleComposer([], [...fx.knownPorts, impostor], []).validate()), ErrorCode.ALREADY_EXISTS);
  assert.equal(codeOf(() => new ModuleComposer([], [], [...fx.knownSlices, fx.sliceA])), ErrorCode.ALREADY_EXISTS);
  assert.equal(codeOf(() => composerOf(fx, [moduleOf('fake', { configSlices: [fixture().sliceA] })]).validate()), ErrorCode.CONFIG_ERROR);
  assert.equal(codeOf(() => composerOf(fx, [
    moduleOf('a'), moduleOf('b', { requires: ['a', 'a'] }),
  ]).installOrder()), ErrorCode.ALREADY_EXISTS);
});

test('安装器只能读取当前模块声明的端口，其他模块声明同一令牌也不能越界读取', () => {
  const fx = fixture();
  const portOf = <T>(): T => 7 as T;
  const consumer = moduleOf('consumer', { installer: ctx => { ctx.port(fx.modelPort); } });
  const owner = moduleOf('owner', { requiredPorts: [fx.modelPort] });
  assert.equal(codeOf(() => composerOf(fx, [owner, consumer]).install({}, portOf)), ErrorCode.NOT_CONFIGURED);
  const result = composerOf(fx, [owner, { ...consumer, optionalPorts: [fx.modelPort] }]).install({}, portOf);
  assert.ok(Object.isFrozen(result.config) && Object.isFrozen(result.ports));
  assert.equal(codeOf(() => result.port(new ServiceKey(fx.modelPort.name))), ErrorCode.NOT_CONFIGURED);
});

test('安装前拒绝未知配置和缺失的实际端口，可选端口未绑定时仍能安装', () => {
  const fx = fixture();
  const calls: string[] = [];
  const first = moduleOf('first', { installer: () => { calls.push('first'); } });
  const missing = <T>(): T => undefined as T;
  const composer = composerOf(fx, [first, moduleOf('consumer', { requiredPorts: [fx.modelPort] })]);
  assert.equal(codeOf(() => composer.install({ typo: {} }, missing)), ErrorCode.CONFIG_ERROR);
  assert.equal(codeOf(() => composer.install({}, missing)), ErrorCode.NOT_CONFIGURED);
  assert.deepEqual(calls, []);
  composerOf(fx, [first, moduleOf('optional', { optionalPorts: [fx.toolsPort] })]).install({}, missing);
  assert.deepEqual(calls, ['first']);
});

test('可选依赖只在安装时生效，拓扑同层保持声明顺序，可选边参与环检测', () => {
  const fx = fixture();
  const consumer = moduleOf('app', { optionalRequires: ['metrics'] });
  assert.deepEqual(composerOf(fx, [consumer]).installOrder(), ['app']);
  const metrics = moduleOf('metrics', { requires: ['b'] });
  const order = composerOf(fx, [consumer, metrics, moduleOf('last', { requires: ['a'] }), moduleOf('a'), moduleOf('b')]);
  assert.deepEqual(order.installOrder(), ['a', 'b', 'metrics', 'last', 'app']);
  assert.equal(codeOf(() => composerOf(fx, [
    consumer, moduleOf('metrics', { requires: ['app'] }),
  ]).validate()), ErrorCode.CONFIG_ERROR);
});

test('真实清单按依赖交付主实例端口，未安装观测模块时仍保留审计与策略', () => {
  const config = ConfigFactory.build({ workspaceRoot: process.cwd(), maxSteps: 1, model: new MockModel(), storage: new MemoryStorage() });
  const installed = new RuntimeStartupPorts().assemble(undefined, config);
  assert.equal(installed.container.get(ServiceKeys.model), config.model);
  assert.equal(installed.container.get(ServiceKeys.storage), config.storage);
  assert.equal(installed.container.get(ServiceKeys.events), config.events);
  assert.ok(installed.contextCacheReadout && installed.toolResultBudgetReadout);
  const withoutMetrics = new RuntimeStartupPorts(MODULE_MANIFEST.filter(item => item.id !== 'evaluation-ops'));
  const next = withoutMetrics.assemble(undefined, config);
  assert.equal(next.contextCacheReadout, undefined);
  assert.ok(next.auditRecorderFactory && next.policySnapshotBuilder && next.authorizationLedgerFactory);
  assert.notEqual(next.auditRecorderFactory, installed.auditRecorderFactory);
  assert.notEqual(next.container, installed.container);
  const noAudit = MODULE_MANIFEST.map(item => item.id === 'audit-receipts'
    ? { ...item, installer: () => ({ events: config.events }) } : item);
  assert.throws(() => new RuntimeStartupPorts(noAudit).assemble(undefined, config),
    (error: unknown) => error instanceof AttestError && error.code === ErrorCode.NOT_CONFIGURED && /auditRecorderFactory/u.test(error.message));
  const duplicate = moduleOf('duplicate', { installer: () => ({ events: config.events }) });
  assert.equal(codeOf(() => new RuntimeStartupPorts([...MODULE_MANIFEST, duplicate]).assemble(undefined, config)), ErrorCode.ALREADY_EXISTS);
  assert.equal(codeOf(() => new RuntimeStartupPorts().assemble(undefined, { ...config, events: config.storage as never })), ErrorCode.NOT_CONFIGURED);
  assert.equal(codeOf(() => new RuntimeStartupPorts().assemble(undefined, { ...config, hooks: {} as never })), ErrorCode.NOT_CONFIGURED);
});

test('组合配置拒绝未知切片、显式 null 和已知切片内的未知键', () => {
  const composer = new ConfigComposer(MANIFEST_SLICES);
  for (const raw of [{ typo: {} }, { modelAccess: null }, { modelAccess: { typo: 1 } }]) {
    assert.equal(codeOf(() => composer.compose(raw)), ErrorCode.CONFIG_ERROR);
  }
});

test('清理按持有顺序逆序执行，中间一项失败也释放其余资源，并发关闭复用相同结果', async () => {
  const resources = new RuntimeResources();
  const calls: string[] = [];
  const failure = new AttestError(ErrorCode.CONFIG_ERROR, '关闭失败');
  resources.retain(() => { calls.push('storage'); });
  resources.retain(async () => { calls.push('proxy'); throw failure; });
  resources.retain(() => { calls.push('guard'); });
  const close = resources.close();
  assert.equal(resources.close(), close);
  await assert.rejects(close, (error: unknown) => error === failure);
  assert.deepEqual(calls, ['guard', 'proxy', 'storage']);
});
