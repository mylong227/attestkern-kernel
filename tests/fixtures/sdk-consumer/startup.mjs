import assert from 'node:assert/strict';
import { AttestKernel, AttestError, ErrorCode, MemoryStorage, MockModel } from '@attestkern/kernel';

const storage = new MemoryStorage();
const create = (promptInjectionGuard) => AttestKernel.create({
  workspaceRoot: process.cwd(), model: new MockModel(), storage,
  receipts: false, telemetry: false,
  config: { promptInjectionGuard, auditPrincipal: 'private-principal', effectJournal: false },
});

for (const name of [
  'ATTESTKERN_PLUGIN_REQUIRE_OS_SANDBOX', 'ATTESTKERN_PLUGIN_REQUIRE_SIGNATURE',
  'ATTESTKERN_PLUGIN_WORKER_PERMISSION', 'ATTESTKERN_ALLOW_REMOTE_PLUGINS',
  'ATTESTKERN_INTENT_POLICY', 'ATTESTKERN_APPROVAL_SUSPEND', 'ATTESTKERN_PROVENANCE_GUARD',
  'ATTESTKERN_SHELL_POLICY', 'ATTESTKERN_TOOL_EXPOSURE', 'ATTESTKERN_SSRF_STRICT',
  'ATTESTKERN_SANDBOX_STRICT', 'ATTESTKERN_EGRESS_ALLOW_PRIVATE', 'ATTESTKERN_EGRESS_PROXY',
  'ATTESTKERN_BROWSER_ENGINE', 'ATTESTKERN_REASONING_POLICY', 'ATTESTKERN_EGRESS_ALLOW_PORTS',
  'ATTESTKERN_MEMORY_GOVERNANCE', 'ATTESTKERN_MEMORY_FORGETTING', 'ATTESTKERN_EMBED_PRELOAD',
  'ATTESTKERN_MODEL_REQUEST_TIMEOUT_MS', 'ATTESTKERN_SELF_VERIFY_TIMEOUT_MS',
]) {
  const previous = process.env[name];
  process.env[name] = 'invalid';
  await assert.rejects(create(false), error => error instanceof AttestError && error.code === ErrorCode.CONFIG_ERROR, name);
  if (previous === undefined) delete process.env[name];
  else process.env[name] = previous;
}

process.env.ATTESTKERN_MAX_STEPS = '3';
process.env.ATTESTKERN_INTENT_POLICY = 'enforce';
process.env.ATTESTKERN_LOOP_MAX_MS = 'private-duration';
const first = await create(false);
let sessionId;
try {
  process.env.ATTESTKERN_INTENT_POLICY = 'off';
  assert.equal(first.capabilities().securityPosture.intentPolicy, 'enforce');
  ({ sessionId } = await first.runTask('hello'));
} finally {
  await first.close();
}
const next = await create('enforce');
try {
  await next.resume(sessionId, 'again');
  await next.resume(sessionId, 'unchanged');
} finally {
  await next.close();
}
process.stdout.write(JSON.stringify({ resumed: true }));
