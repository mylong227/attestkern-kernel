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
import { ServiceKey } from '../../src/kernel/core/serviceKey.ts';
import { ConfigSlice } from '../../src/kernel/config/slices/configSlice.ts';
import { ModuleComposer } from '../../src/kernel/composition/moduleComposer.ts';
import type { ModuleContribution } from '../../src/kernel/composition/moduleContribution.ts';
import { MODULE_MANIFEST, MANIFEST_SLICES } from '../../src/kernel/composition/moduleManifest.ts';
import { ServiceKeys } from '../../src/kernel/composition/serviceKeys.ts';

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
  const composer = new ModuleComposer(MODULE_MANIFEST, Object.values(ServiceKeys), MANIFEST_SLICES);
  composer.validate();
  assert.ok(composer.installOrder().length >= 2);
});
