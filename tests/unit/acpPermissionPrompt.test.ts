import assert from 'node:assert/strict';
import { test } from 'vitest';
import { AcpPermissionPrompt } from '../../src/protocols/acp/acpPermissionPrompt.ts';

test('审批展示可截断，记忆键仍区分完整输入，换序不影响同一请求', () => {
  const request = { sessionId: 's', toolName: 'write', target: 'file.ts' };
  const text = '中'.repeat(3000);
  const prompt = new AcpPermissionPrompt({ ...request, args: { text, path: 'a' } });
  const reordered = new AcpPermissionPrompt({ ...request, args: { path: 'a', text } });
  const other = new AcpPermissionPrompt({ ...request, args: { text, path: 'b' } });
  assert.equal(prompt.memoryKey, reordered.memoryKey);
  assert.notEqual(prompt.memoryKey, other.memoryKey);
  const message = prompt.message('s', 7);
  const input = message.toolCall.rawInput;
  assert.ok(input && typeof input === 'object' && 'truncated' in input && input.truncated === true);
  assert.ok('preview' in input && typeof input.preview === 'string');
  assert.ok(Buffer.byteLength(input.preview) <= 8192);
  assert.ok(!input.preview.endsWith('\uFFFD'));
  assert.ok(message.options.some(option => option.optionId === 'allow-always'));
});

test('目标不可辨识时拒绝记住客户端伪造的总是允许', () => {
  const prompt = new AcpPermissionPrompt({ sessionId: 's', toolName: 'shell', target: ' shell ' });
  const offered = prompt.message('s', 3).options.map(option => option.optionId);
  assert.deepEqual(offered, ['allow-once', 'reject-once', 'reject-always']);
  assert.equal(AcpPermissionPrompt.remember({ outcome: 'selected', optionId: 'allow-always' }, offered), false);
  assert.equal(AcpPermissionPrompt.remember({ outcome: 'selected', optionId: 'reject-always' }, offered), true);
  assert.equal(AcpPermissionPrompt.remember({ outcome: 'cancelled' }, offered), false);
});
