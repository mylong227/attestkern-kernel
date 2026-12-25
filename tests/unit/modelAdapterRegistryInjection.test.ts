/**
 * 阶段3步骤3.3-a/b：模型适配器注册表去全局默认实例 + 扩展演练。
 *
 * 判据：工厂每次返回独立表；扩展演练只需在 model-access 贡献清单上追加一行注册，
 * 不改 core / ConfigFactory / ConfigBuilder 默认表；重复 id fail-closed。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
test('模型没有已登记的默认端点时，拒绝装配且不调用适配器工厂', () => {
  const registry = new ModelAdapterRegistry([{
    id: MOCK_ADAPTER_ID,
    defaultsId: 'nonexistent-adapter-endpoint',
    create: () => assert.fail('缺少端点时不能构造适配器'),
  }]);
  assert.throws(() => new ConfigBuilder(registry).buildRouterAdapter({ model: 'test' }), {
    code: 'CONFIG_ERROR', message: /未登记于 defaults\/endpoints\.json/u,
  });
});


import { MockModel, type ModelPort } from '../../src/index.ts';
import {
  createModelAdapterRegistry,
  MOCK_ADAPTER_ID,
  ModelAdapterRegistry,
  type ModelAdapterConfig,
  type ModelAdapterSpec,
} from '../../src/kernel/adapters/model/modelAdapterRegistry.ts';
import { ConfigBuilder } from '../../src/kernel/config/configBuilder.ts';

const probeOf = (received: { model: string }): ModelPort => ({
  name: 'probe-test-model',
  generate: async () => {
    received.model = 'called';
    return { text: 'ok' };
  },
});

test('宿主通过模型注册表查询规格并创建顶层 SDK 的模型', () => {
  const registry = createModelAdapterRegistry();
  assert.ok(registry instanceof ModelAdapterRegistry);
  const spec: ModelAdapterSpec | undefined = registry.get(MOCK_ADAPTER_ID);
  assert.ok(spec);
  const config: ModelAdapterConfig = { baseUrl: '', model: MOCK_ADAPTER_ID };
  assert.ok(spec.create(config) instanceof MockModel);
});

test('工厂每次返回独立注册表，表体内容一致但无共享可变实例', () => {
  const first = createModelAdapterRegistry();
  const second = createModelAdapterRegistry();
  assert.notEqual(first, second);
  assert.deepEqual(first.ids(), second.ids());
});

test('扩展演练：追加一行测试 codec 即可路由，默认表与 core 零改动', () => {
  const received = { model: '' };
  const registry = createModelAdapterRegistry([
    {
      id: 'probe-test',
      create: (config) => {
        received.model = config.model;
        return probeOf(received);
      },
    },
  ]);
  assert.ok(registry.ids().includes('probe-test'));
  assert.equal(createModelAdapterRegistry().ids().includes('probe-test'), false, '默认表不被扩展污染');

  const model = new ConfigBuilder(registry).buildRouterAdapter(
    { model: 'probe-model', adapter: 'probe-test' } as never,
  );
  assert.equal(model.name, 'probe-test-model');
  assert.equal(received.model, 'probe-model');
});

test('扩展注册重复 id ⇒ fail-closed（不让后写静默覆盖先写）', () => {
  assert.throws(
    () => createModelAdapterRegistry([{ id: 'mock', create: () => probeOf({ model: '' }) }]),
    /重复 id/u,
  );
});

test('注册表拒绝非法规格且扩展对象修改不能改变已注册的工厂', () => {
  for (const spec of [{ id: 'broken' }, { id: null }, { id: 'bad', create: true }]) {
    assert.throws(() => createModelAdapterRegistry([spec as never]), { code: 'CONFIG_ERROR' });
  }
  const extra = { id: 'probe', create: () => probeOf({ model: '' }) };
  const registered = createModelAdapterRegistry([extra]);
  extra.id = 'mutated';
  extra.create = () => new MockModel();
  assert.equal(registered.get('probe')?.create({ baseUrl: '', model: 'test' }).name, 'probe-test-model');
  assert.equal(registered.get('mutated'), undefined);
});
