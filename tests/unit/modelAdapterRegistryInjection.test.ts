/**
 * 阶段3步骤3.3-a：模型适配器注册表去全局默认实例。
 *
 * 判据：工厂每次返回独立表；ConfigBuilder 构造注入的表可承载测试用 codec，
 * 新增 provider 不需要改 core / ConfigFactory 的默认表。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { ModelPort } from '../../src/contracts/ports/model/model.ts';
import {
  createModelAdapterRegistry,
  ModelAdapterRegistry,
} from '../../src/kernel/adapters/model/modelAdapterRegistry.ts';
import { ConfigBuilder } from '../../src/kernel/config/configBuilder.ts';

test('工厂每次返回独立注册表，表体内容一致但无共享可变实例', () => {
  const first = createModelAdapterRegistry();
  const second = createModelAdapterRegistry();
  assert.notEqual(first, second);
  assert.deepEqual(first.ids(), second.ids());
});

test('ConfigBuilder 使用注入的注册表：测试用 codec 走 buildRouterAdapter 无需改 core', () => {
  let receivedModel = '';
  const probe: ModelPort = {
    name: 'probe-test-model',
    generate: async () => ({ text: 'ok' }),
  };
  const registry = new ModelAdapterRegistry([
    {
      id: 'probe-test',
      create: (config) => {
        receivedModel = config.model;
        return probe;
      },
    },
  ]);
  const builder = new ConfigBuilder(registry);
  const model = builder.buildRouterAdapter(
    { model: 'probe-model', adapter: 'probe-test' } as never,
  );
  assert.equal(model.name, 'probe-test-model');
  assert.equal(receivedModel, 'probe-model');
  assert.deepEqual(registry.ids(), ['probe-test'], '注入表不被默认表污染');
});
