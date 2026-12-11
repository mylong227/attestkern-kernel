/**
 * cov-200b / user 残余缺口：提问取消竞速的四条路径（未传 signal / 已取消 / 等待中取消 / 正常完成）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { AskAnswer } from '../../../../src/contracts/ports/runtime/userResponder/askAnswer.ts';
import type { UserResponder } from '../../../../src/contracts/ports/runtime/userResponder/userResponder.ts';
import { ResponderCancellation } from '../../../../src/kernel/adapters/user/responderCancellation.ts';
import { CancelledError } from '../../../../src/kernel/core/loop/cancelledError.ts';

const QUESTIONS = [{ id: 'q1', question: '继续吗？' }];
const ANSWERS: readonly AskAnswer[] = [{ id: 'q1', selected: ['yes'] }];

const responderOf = (
  ask: UserResponder['ask'],
  cancelPending?: (sessionId: string) => void,
): UserResponder => ({ name: 'fake', ask, ...(cancelPending === undefined ? {} : { cancelPending }) } as never);

test('ResponderCancellation：未传 signal 时直接透传回答', async () => {
  const answers = await ResponderCancellation.ask(responderOf(async () => ANSWERS), QUESTIONS, {
    sessionId: 's',
  });
  assert.equal(answers, ANSWERS);
});

test('ResponderCancellation：signal 已取消时立即抛 CancelledError 并清理挂起项', async () => {
  const cancelled: string[] = [];
  const controller = new AbortController();
  controller.abort('user');
  const responder = responderOf(
    () => new Promise<readonly AskAnswer[]>(() => undefined),
    (sessionId) => cancelled.push(sessionId),
  );

  await assert.rejects(
    ResponderCancellation.ask(responder, QUESTIONS, { sessionId: 's', signal: controller.signal }),
    (error: unknown) => CancelledError.is(error),
  );
  assert.deepEqual(cancelled, ['s']);
});

test('ResponderCancellation：等待中被取消时拒绝，正常完成与内层失败分别透传', async () => {
  const cancelled: string[] = [];
  let settle: ((answers: readonly AskAnswer[]) => void) | undefined;
  const controller = new AbortController();
  const pending = ResponderCancellation.ask(
    responderOf(
      () => new Promise<readonly AskAnswer[]>((resolve) => {
        settle = resolve;
      }),
      (sessionId) => cancelled.push(sessionId),
    ),
    QUESTIONS,
    { sessionId: 's', signal: controller.signal },
  );
  controller.abort('user');
  await assert.rejects(pending, (error: unknown) => CancelledError.is(error));
  assert.deepEqual(cancelled, ['s']);

  const normal = await ResponderCancellation.ask(
    responderOf(async () => {
      await Promise.resolve();
      return ANSWERS;
    }),
    QUESTIONS,
    { sessionId: 's', signal: new AbortController().signal },
  );
  assert.deepEqual(normal, ANSWERS);

  await assert.rejects(
    ResponderCancellation.ask(
      responderOf(async () => {
        await Promise.resolve();
        throw new Error('inner');
      }),
      QUESTIONS,
      { sessionId: 's', signal: new AbortController().signal },
    ),
    /inner/u,
  );

  // 不实现 cancelPending 的端口：取消仍要生效（可选通道缺失不阻断开）。
  const controllerNoHook = new AbortController();
  const pendingNoHook = ResponderCancellation.ask(
    responderOf(() => new Promise<readonly AskAnswer[]>(() => undefined)),
    QUESTIONS,
    { sessionId: 's', signal: controllerNoHook.signal },
  );
  controllerNoHook.abort('shutdown');
  await assert.rejects(pendingNoHook, (error: unknown) => CancelledError.is(error));

  assert.equal(typeof settle, 'function');
});
