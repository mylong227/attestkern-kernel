import assert from 'node:assert/strict';
import {
  AttestError, AttestKernel, AutoApproval, ConfigFactory, ErrorCode, MemoryStorage, MockModel,
  PassthroughSandbox, SilentEventPort,
} from '@attestkern/kernel';
import { createModelAdapterRegistry, MOCK_ADAPTER_ID } from '@attestkern/kernel/adapters';

const existing = createModelAdapterRegistry();
const defaultIds = existing.ids();
const config = { baseUrl: '', model: MOCK_ADAPTER_ID };
const extension = {
  id: 'sdk-probe',
  create: ({ model }) => ({ name: model, generate: async () => ({ text: 'ok' }) }),
};

// 先加入有效扩展，再触发失败，检查默认注册表不受影响。
assert.throws(
  () => createModelAdapterRegistry([extension, { id: 'missing-factory' }]),
  { code: ErrorCode.CONFIG_ERROR },
);
assert.deepEqual(existing.ids(), defaultIds);
assert.deepEqual(createModelAdapterRegistry().ids(), defaultIds);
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
const registered = retry.get(extension.id);
extension.create = () => new MockModel();
assert.equal(Object.isFrozen(registered), true);
const model = registered.create({ baseUrl: '', model: 'probe-model' });
// 第三方模型同样受宿主启动门禁约束，不能组合全自动审批与无隔离沙箱。
assert.throws(
  () => ConfigFactory.build({
    workspaceRoot: process.cwd(), model, storage: new MemoryStorage(), events: new SilentEventPort(),
    approvals: new AutoApproval(), sandbox: new PassthroughSandbox(),
  }),
  { code: ErrorCode.CONFIG_ERROR },
);
const kernel = await AttestKernel.create({
  workspaceRoot: process.cwd(), model, storage: new MemoryStorage(), receipts: false, telemetry: false,
});
try {
  const result = await kernel.runTask('verify custom provider');
  assert.equal(result.finalText, 'ok');
} finally {
  await kernel.close();
}
process.stdout.write(JSON.stringify({
  model: model.name,
  inDefaults: createModelAdapterRegistry().get(extension.id) !== undefined,
}));
