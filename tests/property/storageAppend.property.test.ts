import assert from 'node:assert/strict';
import { test } from 'vitest';
import { AttestError, ErrorCode, MemoryStorage, type SessionEvent, type StoragePort } from '../../src/index.ts';
import { rng } from './harness.ts';

const event = (seq: number, content: string): SessionEvent => ({
  sessionId: 'session',
  id: `e-${String(seq)}`,
  timestamp: '2026-12-01T00:00:00.000Z',
  type: 'system',
  seq,
  payload: { content },
});

test('追加契约要求前缀内容一致，拒绝时已有事件保持原样', async () => {
  const random = rng(5733);
  const storage: StoragePort = new MemoryStorage();
  assert.ok(storage.append);
  for (let sample = 0; sample < 64; sample += 1) {
    const prefix = Array.from({ length: random.int(1, 12) }, (_, i) => event(i + 1, random.string(18)));
    const index = random.int(0, prefix.length - 1);
    const altered = prefix.map((item, i) => i === index ? { ...item, payload: { replaced: true } } : item);
    const next = event(prefix.length + 1, 'next');
    await storage.save('session', prefix);
    await assert.rejects(storage.append('session', [...altered, next], prefix.length),
      (error) => error instanceof AttestError && error.code === ErrorCode.VERIFICATION_FAILED);
    assert.deepEqual(await storage.load('session'), prefix);
    await storage.append('session', [...prefix, next], prefix.length);
    assert.deepEqual(await storage.load('session'), [...prefix, next]);
  }
});

test('两个写者同时从同一前缀追加时，只有一个成功，另一实例的同名会话互不影响', async () => {
  const first = new MemoryStorage();
  const second = new MemoryStorage();
  const prefix = [event(1, 'initial')];
  await Promise.all([first.save('session', prefix), second.save('session', prefix)]);
  const candidates = ['left', 'right'].map((name) => [...prefix, event(2, name)]);
  const results = await Promise.allSettled(candidates.map((events) => first.append('session', events, 1)));
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
  const rejected = results.find((result) => result.status === 'rejected');
  assert.ok(rejected?.reason instanceof AttestError);
  assert.equal(rejected.reason.code, ErrorCode.VERIFICATION_FAILED);
  assert.deepEqual(await first.load('session'), candidates[results.findIndex((result) => result.status === 'fulfilled')]);
  assert.deepEqual(await second.load('session'), prefix);
});
