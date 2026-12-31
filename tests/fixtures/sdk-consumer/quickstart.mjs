import assert from 'node:assert/strict';
import { AttestKernel } from '@attestkern/kernel';

delete process.env.DEEPSEEK_API_KEY;
const kernel = await AttestKernel.create('mock');
try {
  const result = await kernel.runTask('你好');
  assert.ok(result.finalText);
  assert.equal(kernel.capabilities().readiness.model, 'mock');
  await assert.rejects(kernel.runTask('无效信号', { signal: {} }), { code: 'INVALID_ARGUMENT' });
} finally {
  await kernel.close();
}
await assert.rejects(AttestKernel.create('deepseek'), { code: 'NOT_CONFIGURED', message: /DEEPSEEK_API_KEY/u });
for (const invalid of [null, [], { model: 'mock' }, { workspacRoot: '.' }, { approvals: {} }]) {
  await assert.rejects(AttestKernel.create('mock', invalid), { code: 'CONFIG_ERROR' });
}
for (const invalid of [
  { storage: 'unknown' }, { storage: null }, { onApproval: true }, { onEvent: 'log' },
  { policy: { costBudgetUsd: 0 } }, { policy: { maxSteps: 3 }, maxSteps: 3 },
  { policy: { requireAudit: true }, features: { receipts: { persist: false } } },
  { policy: { auditRecords: false } }, { features: { unknown: true } },
  { integrations: { tenantId: 'tenant' } }, { integrations: { storage: {} } },
  { integrations: { providerPresets: 'invalid' } }, { integrations: { mcpServers: false } },
  { storage: 'memory', integrations: { storage: { name: 'host', load: async () => [], save: async () => {} } } },
]) {
  await assert.rejects(AttestKernel.create('mock', invalid), { code: 'CONFIG_ERROR' });
}
process.stdout.write(JSON.stringify({ passed: true }));
