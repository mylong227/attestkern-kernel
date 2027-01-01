import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test, vi } from 'vitest';
import { AttestKernel } from '../../src/index.ts';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'attestkern-sdk-session-'));
  vi.stubEnv('ATTESTKERN_HOME', join(root, 'home'));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

test('session 组经任务实例可用：查看、分叉点、历史分叉与带执行的分叉', async () => {
  const kernel = await AttestKernel.create('mock', { workspaceRoot: root });
  try {
    const first = await kernel.runTask('你好', { sessionId: 'main' });
    assert.equal(first.status, 'completed');
    const view = await kernel.session.view('main');
    assert.equal(view.sessionId, 'main');
    assert.deepEqual(view.pending, []);
    const points = await kernel.session.forkPoints('main');
    assert.ok(points.length >= 1, '完成的回合应产生分叉点');
    const branch = await kernel.session.fork('main', { at: points[0]! });
    assert.ok(branch.sessionId && branch.sessionId !== 'main');
    assert.deepEqual((await kernel.session.view(branch.sessionId)).pending, []);
    const run = await kernel.session.fork('main', '在新分支上继续');
    assert.equal(run.status, 'completed');
    assert.notEqual(run.sessionId, 'main');
    assert.equal(run.deliverable, null);
    assert.ok(Object.isFrozen(kernel.session));
  } finally {
    await kernel.close();
  }
  await assert.rejects(kernel.session.view('main'), { code: 'NOT_READY', sessionId: 'main' });
  await assert.rejects(kernel.session.fork('main', '继续'), { code: 'NOT_READY', sessionId: 'main' });
});

test('session 组在派发前拒绝非法意图，并把底层拒绝原码带回会话编号', async () => {
  const kernel = await AttestKernel.create('mock', { workspaceRoot: root });
  try {
    await kernel.runTask('你好', { sessionId: 'main' });
    const invalid = { code: 'INVALID_ARGUMENT', retryable: false, nextAction: 'check_input' };
    await assert.rejects(kernel.session.view(' '), invalid);
    await assert.rejects(kernel.session.fork('main', ''), invalid);
    // 结构合法但不存在的分叉点由底层判为 CONFLICT，不是参数错误。
    await assert.rejects(kernel.session.fork('main', { at: { seq: 1 } as never }), { code: 'CONFLICT', sessionId: 'main' });
    await assert.rejects(kernel.session.fork('main', '继续', { extra: true } as never), invalid);
    await assert.rejects(kernel.session.steer('main', '补充', { images: 'x' } as never), invalid);
    await assert.rejects(kernel.session.classify('main', ''), invalid);
    await assert.rejects(kernel.session.steer('main', '补充'), { code: 'CONFLICT', sessionId: 'main' });
    // 模拟模型的回合没有检查点：预览如实报 NOT_FOUND，不伪造可恢复项。两阶段恢复的正向路径由底层既有用例覆盖。
    await assert.rejects(kernel.session.preview('main'), { code: 'NOT_FOUND', sessionId: 'main' });
    await assert.rejects(kernel.session.preview('main', { paths: ['a.txt'] }), invalid);
    await assert.rejects(kernel.session.preview('main', { label: ' ' }), invalid);
    await assert.rejects(kernel.session.restore('main', { previewId: 'p' } as never), invalid);
    await assert.rejects(kernel.session.restore('main', { label: 'cp' } as never), invalid);
    // 结构合法但不存在的预览标识交给底层裁决，原码随会话编号带回。
    await assert.rejects(kernel.session.restore('main', { label: 'cp', previewId: 'stale-preview' }), error =>
      error instanceof Error && 'code' in error && error.code !== 'INVALID_ARGUMENT' && 'sessionId' in error && error.sessionId === 'main');
  } finally {
    await kernel.close();
  }
});
