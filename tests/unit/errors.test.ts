import { test } from 'vitest';
import assert from 'node:assert/strict';
import { AttestError, ErrorCode } from '../../src/contracts/errors/attestError.ts';
import { ConfigError } from '../../src/kernel/config/configError.ts';
import { ModelCallError } from '../../src/contracts/ports/model/model.ts';
import { EgressBlockedError } from '../../src/kernel/adapters/sandbox/networkEgressGuard.ts';

test('AttestError：携带稳定错误码', () => {
  const err = new AttestError(ErrorCode.UNKNOWN, 'boom');
  assert.strictEqual(err.code, 'UNKNOWN');
  assert.strictEqual(err.name, 'AttestError');
  assert.ok(err instanceof Error);
  assert.ok(err instanceof AttestError);
});

test('错误子类：迁移后 code 与类名正确', () => {
  assert.strictEqual(new ConfigError('bad').code, ErrorCode.CONFIG_ERROR);
  assert.strictEqual(new ConfigError('bad').name, 'ConfigError');

  const modelErr = new ModelCallError('5xx', { status: 500, retryable: true });
  assert.strictEqual(modelErr.code, ErrorCode.MODEL_CALL_ERROR);
  assert.strictEqual(modelErr.retryable, true);

  const egress = new EgressBlockedError('blocked', 'http://x/');
  assert.strictEqual(egress.code, ErrorCode.EGRESS_BLOCKED);
  assert.strictEqual(egress.url, 'http://x/');
});
