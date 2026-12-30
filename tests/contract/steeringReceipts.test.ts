import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, test, vi } from 'vitest';
import { AttestError, AttestKernel, ErrorCode, MemoryStorage, type ModelPort } from '../../src/index.ts';

const open = async (generate: ModelPort['generate'], maxSteps = 4) => {
  const root = await mkdtemp(join(tmpdir(), 'steer-receipts-'));
  vi.stubEnv('ATTESTKERN_HOME', join(root, 'home'));
  const storage = new MemoryStorage();
  const kernel = await AttestKernel.create({
    workspaceRoot: root, workbench: false, storage, maxSteps, telemetry: false, receipts: false,
    model: { name: 'controlled', generate },
  });
  onTestFinished(async () => {
    await kernel.close();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  return { kernel, storage };
};
const block = () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const generate: ModelPort['generate'] = async () => {
    entered.resolve();
    await release.promise;
    return { text: 'ok' };
  };
  return { generate, started: entered.promise, finish: () => release.resolve() };
};
const active = (kernel: AttestKernel, sessionId = 's') => {
  const turnId = kernel.activeTurnId(sessionId);
  assert.ok(turnId);
  return turnId;
};

test('R19-4 同 ID 重试只有一条记录，重复文本可独立送达，收据指向真实用户事件', async () => {
  const task = block();
  const generate = vi.fn<ModelPort['generate']>().mockResolvedValue({ text: 'done' }).mockImplementationOnce(task.generate);
  const { kernel, storage } = await open(generate);
  const run = kernel.runTask('initial', undefined, undefined, 's');
  await task.started;
  const turnId = active(kernel);
  const input = { turnId, messageId: '1', text: 'same text' };
  const send = (messageId: string) => kernel.steer('s', { ...input, messageId });
  const first = send('1');
  const retry = send('1');
  const second = send('2');
  const third = kernel.steer('s', { ...input, messageId: '3', text: 'distinct' });
  task.finish();
  assert.equal(first.status, 'queued');
  assert.equal(kernel.steer('s', { ...input, text: 'replacement' }).status, 'rejected');
  assert.equal(kernel.steer('s', { ...input, turnId: 'old' }).status, 'rejected');
  assert.equal(kernel.steer('s', { ...input, text: ' ' }).status, 'rejected');
  assert.equal(send(' ').status, 'rejected');
  assert.equal(send('x'.repeat(513)).status, 'rejected');
  assert.equal(kernel.steer('s', { ...input, images: [{ url: '' }] }).status, 'rejected');
  assert.equal(kernel.steer('s', { ...input, files: [{ name: 'local', mediaType: 'text/plain', path: 'local' }] }).status, 'rejected');
  const result = await run;
  const receipts = await Promise.all([first.completion, second.completion, third.completion]);
  assert.deepEqual(await retry.completion, receipts[0]);
  const events = (await storage.load('s')).filter(event => event.type === 'user').slice(1);
  assert.equal(events.length, 3);
  assert.equal(result.events.filter(event => event.type === 'user').length, 4);
  for (const [index, event] of events.entries()) {
    assert.deepEqual(receipts[index], { status: 'applied', eventId: event.id, seq: event.seq });
    assert.deepEqual(event.payload, { content: index === 2 ? 'distinct' : input.text, turnId, messageId: String(index + 1) });
    const next = generate.mock.calls[index + 1]![0];
    assert.equal(next.messages.filter(message => message.role === 'user').at(-1)?.content, index === 2 ? 'distinct' : input.text);
  }
  assert.equal(kernel.activeTurnId('s'), undefined);
  assert.equal(send('4').status, 'ended');
});

test('R19-4 并发提交 65 条，队列最多 64 条，回合结束后每条都有明确结果', async () => {
  const task = block();
  const { kernel } = await open(task.generate, 2);
  const run = kernel.runTask('initial', undefined, undefined, 's');
  await task.started;
  const turnId = active(kernel);
  const requests = await Promise.all(Array.from({ length: 65 }, async (_, index) =>
    kernel.steer('s', { turnId, messageId: String(index), text: 'correction' })));
  const retry = kernel.steer('s', { turnId, messageId: '0', text: 'correction' });
  task.finish();
  await run;
  assert.equal(requests.filter(item => item.status === 'queued').length, 64);
  assert.equal(requests.at(-1)?.status, 'full');
  assert.equal(retry.status, 'queued');
  const statuses = await Promise.all(requests.map(async item => (await item.completion).status));
  assert.deepEqual(statuses, ['applied', ...Array<string>(63).fill('ended'), 'full']);
  assert.equal(kernel.agent.steering.size('s'), 0);
});

test('R19-4 取消会话只释放尚未消费的插话', async () => {
  const task = block();
  const { kernel } = await open(task.generate);
  const run = kernel.runTask('initial', undefined, undefined, 's');
  await task.started;
  const input = { turnId: active(kernel), messageId: '1', text: 'unread' };
  const receipt = kernel.steer('s', input);
  kernel.cancel('user', 's');
  task.finish();
  await assert.rejects(run, { reason: 'user' });
  assert.equal((await receipt.completion).status, 'cancelled');
  assert.equal(kernel.steer('s', input).status, 'ended');
  assert.equal((await kernel.sessionView('s')).events.filter(event => event.type === 'user').length, 1);
});

test('R19-4 持久化失败不能签发已保存的收据', async () => {
  const task = block();
  const { kernel, storage } = await open(task.generate);
  const run = kernel.runTask('initial', undefined, undefined, 's');
  await task.started;
  const error = new AttestError(ErrorCode.INTERNAL_ERROR, '写入失败');
  vi.spyOn(storage, 'save').mockRejectedValue(error);
  vi.spyOn(storage, 'append').mockRejectedValue(error);
  const receipt = kernel.steer('s', { turnId: active(kernel), messageId: '1', text: 'unsaved' });
  task.finish();
  await run;
  assert.deepEqual(await receipt.completion, { status: 'unknown' });
  assert.doesNotMatch(JSON.stringify(await storage.load('s')), /unsaved/u);
});

test('R19-5 父子会话同时插话，消息 ID 相同仍然隔离', async () => {
  const parent = block();
  const child = block();
  const generate = vi.fn<ModelPort['generate']>().mockResolvedValue({ text: 'ok' });
  const { kernel } = await open(generate);
  const { sessionId } = await kernel.runTask('shared');
  const [point] = await kernel.forkPoints(sessionId);
  assert.ok(point);
  const branch = await kernel.forkAt(sessionId, point);
  generate.mockImplementationOnce(parent.generate).mockImplementationOnce(child.generate);
  const original = kernel.resume(sessionId, 'parent');
  await parent.started;
  const fork = kernel.resume(branch.sessionId, 'child');
  await child.started;
  const left = { messageId: 'same', text: 'only-original', turnId: active(kernel, sessionId) };
  const right = { messageId: 'same', text: 'only-branch', turnId: active(kernel, branch.sessionId) };
  const a = kernel.steer(sessionId, left);
  const b = kernel.steer(branch.sessionId, right);
  const wrong = kernel.steer(branch.sessionId, left);
  child.finish();
  parent.finish();
  const outputs = await Promise.all([original, fork]);
  assert.equal(wrong.status, 'rejected');
  assert.equal((await a.completion).status, 'applied');
  assert.equal((await b.completion).status, 'applied');
  assert.match(JSON.stringify(outputs[0].events), /only-original/u);
  assert.doesNotMatch(JSON.stringify(outputs[0].events), /only-branch/u);
  assert.match(JSON.stringify(outputs[1].events), /only-branch/u);
  assert.doesNotMatch(JSON.stringify(outputs[1].events), /only-original/u);
});

test('R19-4 空转触发停止时不接收最后一步插话，旧布尔入口仍在步骤边界消费', async () => {
  const third = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const generate = vi.fn<ModelPort['generate']>().mockResolvedValue({ text: 'summary' })
    .mockResolvedValueOnce({}).mockResolvedValueOnce({}).mockImplementationOnce(async () => {
      third.resolve();
      await release.promise;
      return {};
    });
  const { kernel } = await open(generate, 6);
  const run = kernel.runTask('initial', undefined, undefined, 's');
  await third.promise;
  const receipt = kernel.steer('s', { turnId: active(kernel), messageId: 'too-late', text: 'not recorded' });
  release.resolve();
  const result = await run;
  assert.equal((await receipt.completion).status, 'ended');
  assert.equal(result.events.filter(event => event.type === 'user').length, 1);
  const old = block();
  generate.mockImplementationOnce(old.generate);
  const next = kernel.runTask('ordinary', undefined, undefined, 'other');
  await old.started;
  const queued = kernel.agent.steering.enqueue('other', 'legacy');
  old.finish();
  const output = await next;
  assert.equal(queued, true);
  assert.equal(output.events.filter(event => event.type === 'user').length, 2);
  assert.match(JSON.stringify(output.events), /legacy/u);
});

test('R16 读取和续跑均拒绝错误会话的存档，不向模型发送其他会话的内容', async () => {
  const generate = vi.fn<ModelPort['generate']>().mockResolvedValue({ text: 'unused' });
  const { kernel, storage } = await open(generate);
  await storage.save('s', [{
    id: 'event', type: 'user', sessionId: 'other', timestamp: '2026-12-30T00:00:00.000Z', seq: 1,
    payload: { content: 'private' },
  }]);
  await assert.rejects(kernel.sessionView('s'), { code: ErrorCode.STORAGE_CORRUPT });
  await assert.rejects(kernel.resume('s', 'resume'), { code: ErrorCode.STORAGE_CORRUPT });
  assert.equal(generate.mock.calls.length, 0);
});
