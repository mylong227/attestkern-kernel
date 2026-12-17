/**
 * 覆盖补测：`adapters/isolation/isolationVmWorker.ts`（vm 执行 Worker 主体）。
 *
 * Worker 正常由 `IsolationLadder` 以独立线程拉起；这里直接调用 `start` 并注入捕获端口，
 * 把「成功 / 文本闸门 / 未自求值 / thenable / 超时 / 普通异常 / 未处理拒绝 / 回传失败」
 * 八条分支拉进覆盖率。进程级监听在每个用例后按基线差集移除，避免污染后续测试。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';
import type { MessagePort } from 'node:worker_threads';

import { IsolationVmWorker } from '../../../../src/kernel/adapters/isolation/isolationVmWorker.ts';
import type { IsolationVmWorkerData } from '../../../../src/kernel/adapters/isolation/isolationVmWorker/isolationVmWorkerData.ts';
import type { IsolationVmWorkerMessage } from '../../../../src/kernel/adapters/isolation/isolationVmWorker/isolationVmWorkerMessage.ts';

// 结果分类用例要容纳并行覆盖率运行时的调度延迟。同步死循环单独使用 20ms 检查超时。
const RESULT_TIMEOUT_MS = 1_000;

/** 捕获 Worker 回传消息的假端口。 */
class CapturePort {
  /** 已回传消息（按顺序）。 */
  public readonly messages: IsolationVmWorkerMessage[] = [];
  /** 等待中的消费者。 */
  private waiter: ((message: IsolationVmWorkerMessage) => void) | undefined;

  /**
   * 记录一条消息并唤醒等待者。
   *
   * @param message Worker 回传消息。
   * @returns 无返回值。
   */
  public postMessage(message: unknown): void {
    const typed = message as IsolationVmWorkerMessage;
    this.messages.push(typed);
    const waiter = this.waiter;
    this.waiter = undefined;
    waiter?.(typed);
  }

  /**
   * 等第一条回传消息（已到则立即返回）。
   *
   * @returns 第一条消息。
   */
  public async next(): Promise<IsolationVmWorkerMessage> {
    const first = this.messages[0];
    if (first !== undefined) return first;
    return await new Promise<IsolationVmWorkerMessage>((resolve) => {
      this.waiter = resolve;
    });
  }
}

/** 第一次回传抛错（模拟结构化克隆失败），第二次正常。 */
class ThrowingPort extends CapturePort {
  /** 是否已经抛过一次。 */
  private thrown = false;

  /**
   * @param message Worker 回传消息。
   * @returns 无返回值。
   */
  public override postMessage(message: unknown): void {
    if (!this.thrown) {
      this.thrown = true;
      throw new Error('not cloneable');
    }
    super.postMessage(message);
  }
}

/**
 * 在受控监听器作用域里跑一次 worker。
 *
 * @param data 源码 / 文件名 / 超时。
 * @param port 捕获端口。
 * @returns 第一条回传消息。
 */
const runWorker = async (
  data: IsolationVmWorkerData,
  port: CapturePort = new CapturePort(),
): Promise<IsolationVmWorkerMessage> => {
  const baselineUncaught = new Set(process.listeners('uncaughtException'));
  const baselineUnhandled = new Set(process.listeners('unhandledRejection'));
  try {
    IsolationVmWorker.start(port as unknown as MessagePort, data);
    return await port.next();
  } finally {
    for (const listener of process.listeners('uncaughtException')) {
      if (!baselineUncaught.has(listener)) process.removeListener('uncaughtException', listener);
    }
    for (const listener of process.listeners('unhandledRejection')) {
      if (!baselineUnhandled.has(listener)) process.removeListener('unhandledRejection', listener);
    }
  }
};

test('IsolationVmWorker：成功路径回传结构化克隆值', async () => {
  const message = await runWorker({ code: '(() => 6 * 7)()', filename: 'ok.js', timeoutMs: RESULT_TIMEOUT_MS });
  assert.deepEqual(message, { kind: 'ok', value: 42 });
});

test('IsolationVmWorker：动态 import 文本闸门 ⇒ payload-unsupported', async () => {
  const message = await runWorker({
    code: "(() => import('node:fs'))()",
    filename: 'import.js',
    timeoutMs: RESULT_TIMEOUT_MS,
  });
  assert.equal(message.kind, 'denied');
  if (message.kind === 'denied') assert.equal(message.code, 'payload-unsupported');
});

test('IsolationVmWorker：返回函数（未自求值）⇒ payload-unsupported', async () => {
  const message = await runWorker({ code: '() => 1', filename: 'lazy.js', timeoutMs: RESULT_TIMEOUT_MS });
  assert.equal(message.kind, 'denied');
  if (message.kind === 'denied') assert.match(message.reason, /必须自求值/u);
});

test('IsolationVmWorker：返回 thenable ⇒ payload-unsupported', async () => {
  const message = await runWorker({
    code: '(() => ({ then: () => 1 }))()',
    filename: 'thenable.js',
    timeoutMs: RESULT_TIMEOUT_MS,
  });
  assert.equal(message.kind, 'denied');
  if (message.kind === 'denied') assert.match(message.reason, /Promise\/thenable/u);
});

test('IsolationVmWorker：同步死循环 ⇒ timeout', async () => {
  const message = await runWorker({
    code: '(() => { while (true) {} })()',
    filename: 'spin.js',
    timeoutMs: 20,
  });
  assert.equal(message.kind, 'denied');
  if (message.kind === 'denied') assert.equal(message.code, 'timeout');
});

test('IsolationVmWorker：普通异常 ⇒ failure（宿主据此归 trap）', async () => {
  const message = await runWorker({
    code: '(() => { throw new Error("boom"); })()',
    filename: 'trap.js',
    timeoutMs: RESULT_TIMEOUT_MS,
  });
  assert.equal(message.kind, 'failure');
});

test('IsolationVmWorker：then getter 死循环 ⇒ payload-unsupported（探测超时 fail-closed）', async () => {
  const message = await runWorker({
    code: '(() => ({ get then() { for (;;) {} } }))()',
    filename: 'then-getter-spin.js',
    timeoutMs: RESULT_TIMEOUT_MS,
  });
  assert.equal(message.kind, 'denied');
  // 探测与主求值共用同一预算：先命中也必须是拒绝，不能放行。
  if (message.kind === 'denied') assert.strictEqual(message.code, 'payload-unsupported');
});

test('IsolationVmWorker：丢弃的 rejected Promise ⇒ failure（进程级兜底）', async () => {
  const message = await runWorker({
    code: '(() => { Promise.reject(new Error("discarded")); return 1; })()',
    filename: 'reject.js',
    timeoutMs: RESULT_TIMEOUT_MS,
  });
  assert.equal(message.kind, 'failure');
});

test('IsolationVmWorker：回传不可克隆时改回可读 failure', async () => {
  const message = await runWorker(
    { code: '(() => 1)()', filename: 'clone.js', timeoutMs: RESULT_TIMEOUT_MS },
    new ThrowingPort(),
  );
  assert.equal(message.kind, 'failure');
  if (message.kind === 'failure') assert.match(message.reason, /无法回传/u);
});
