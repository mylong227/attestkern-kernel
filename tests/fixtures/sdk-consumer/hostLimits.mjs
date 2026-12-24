import assert from 'node:assert/strict';
import {
  AttestKernel, DenyApproval, ErrorCode, MemoryStorage, MockModel, SilentEventPort,
} from '@attestkern/kernel';
import { runtimeLimits } from '@attestkern/kernel/runtime';

const limits = {
  http: {
    headersTimeoutMs: 2100, requestTimeoutMs: 4200, maxBodyBytes: 4096,
    staticCacheMaxEntries: 3, staticCacheMaxBytes: 8192,
  },
  preview: { headersTimeoutMs: 3100, requestTimeoutMs: 6200, maxConnections: 7 },
};

const kernel = await AttestKernel.create({
  workspaceRoot: process.cwd(),
  model: new MockModel(),
  storage: new MemoryStorage(),
  approvals: new DenyApproval(),
  config: { limits, events: new SilentEventPort() },
  receipts: false,
  telemetry: false,
});

try {
  const declared = kernel.config.limits;
  assert.deepEqual(declared, limits);
  for (const section of ['http', 'preview']) {
    assert.notEqual(declared[section], limits[section]);
    assert.ok(Object.isFrozen(declared[section]));
  }

  // 逐键传入不同于显式配置的值，检出两个分组之间同名超时的误接线。
  const hostLimits = [
    ['http', 'headersTimeoutMs', 'ATTESTKERN_HTTP_HEADERS_TIMEOUT_MS', 1, 86_400_000],
    ['http', 'requestTimeoutMs', 'ATTESTKERN_HTTP_REQUEST_TIMEOUT_MS', 1, 86_400_000],
    ['http', 'maxBodyBytes', 'ATTESTKERN_HTTP_MAX_BODY_BYTES', 1024, 1_073_741_824],
    ['http', 'staticCacheMaxEntries', 'ATTESTKERN_HTTP_STATIC_CACHE_MAX_ENTRIES', 1, 100_000],
    ['http', 'staticCacheMaxBytes', 'ATTESTKERN_HTTP_STATIC_CACHE_MAX_BYTES', 1024, 1_073_741_824],
    ['preview', 'headersTimeoutMs', 'ATTESTKERN_PREVIEW_HEADERS_TIMEOUT_MS', 1, 86_400_000],
    ['preview', 'requestTimeoutMs', 'ATTESTKERN_PREVIEW_REQUEST_TIMEOUT_MS', 1, 86_400_000],
    ['preview', 'maxConnections', 'ATTESTKERN_PREVIEW_MAX_CONNECTIONS', 1, 100_000],
  ];
  const baseline = runtimeLimits.defaults();
  const verified = { http: {}, preview: {} };
  for (const [section, key, name, min, max] of hostLimits) {
    const env = { [name]: String(max) };
    const fromEnv = runtimeLimits.resolve(undefined, env);
    assert.deepEqual(fromEnv, { ...baseline, [section]: { ...baseline[section], [key]: max } }, name);
    verified[section][key] = runtimeLimits.resolve(declared, env)[section][key];
    const atMinimum = runtimeLimits.resolve({ [section]: { [key]: min } }, env);
    assert.equal(atMinimum[section][key], min, name);
    assert.equal(fromEnv[section][key], max, name);
    for (const invalid of [min - 1, max + 1]) {
      assert.throws(() => runtimeLimits.resolve({ [section]: { [key]: invalid } }, env), {
        code: ErrorCode.INVALID_ARGUMENT,
      }, name);
    }
  }
  assert.deepEqual(verified, limits);
  process.stdout.write(JSON.stringify({
    http: Object.keys(verified.http).length,
    preview: Object.keys(verified.preview).length,
  }));
} finally {
  await kernel.close();
}
