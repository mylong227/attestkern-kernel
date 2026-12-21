import assert from 'node:assert/strict';
import { AttestError, ErrorCode, MockModel } from '@attestkern/kernel';
import { createModelAdapterRegistry, MOCK_ADAPTER_ID } from '@attestkern/kernel/adapters';

const existing = createModelAdapterRegistry();
const defaultIds = existing.ids();
const config = { baseUrl: '', model: MOCK_ADAPTER_ID };
const extension = {
  id: 'sdk-probe',
  create: ({ model }) => ({ name: model, generate: async () => ({ text: 'ok' }) }),
};

// 先加入有效扩展，再触发冲突，才能发现失败时部分注册泄漏的问题。
for (const id of [MOCK_ADAPTER_ID, extension.id]) {
  assert.throws(
    () => createModelAdapterRegistry([extension, { ...extension, id }]),
    (error) => error instanceof AttestError && error.code === ErrorCode.CONFIG_ERROR,
    `重复的模型适配器标识 ${id} 应被拒绝`,
  );
  for (const registry of [existing, createModelAdapterRegistry()]) {
    assert.deepEqual(registry.ids(), defaultIds);
    assert.equal(registry.get(extension.id), undefined);
    assert.ok(registry.get(MOCK_ADAPTER_ID).create(config) instanceof MockModel);
  }
}

const retry = createModelAdapterRegistry([extension]);
const model = retry.get(extension.id).create({ baseUrl: '', model: 'probe-model' });
process.stdout.write(JSON.stringify({
  model: model.name,
  inDefaults: createModelAdapterRegistry().get(extension.id) !== undefined,
}));
