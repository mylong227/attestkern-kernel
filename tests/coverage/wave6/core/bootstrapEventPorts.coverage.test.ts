/**
 * 覆盖补测（wave6 / bootstrap 事件端口）：
 *  - `TeeEventPort`：单端口 emit/flush 抛错不影响其余端口；
 *  - `ActionReceiptRecorder`：call/result 配对、缺字段/无配对跳过、待配对上限淘汰、
 *    追加失败与持久化失败经 flush 如实上报；toolCalls 关闭时零观察；
 *  - `ReceiptObservingEventPort`：观察异常不阻断转发；flush 先回执后内层；
 *  - `AttestKernelSupport`：摘要/文件名/时间戳与未签名证书 fail-closed。
 *
 * 回执链用真实内存 ReceiptChain（无签名器），不落盘、不起进程。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ReceiptChain } from '../../../../src/kernel/receipts/receiptChain.ts';
import { SessionRecorder } from '../../../../src/kernel/composition/sessionRecorder.ts';
import { AppendOnlyEventLog } from '../../../../src/kernel/core/appendOnlyEventLog.ts';
import { ActionReceiptRecorder } from '../../../../src/kernel/bootstrap/attestKernelEventPorts/actionReceiptRecorder.ts';
import { ReceiptObservingEventPort } from '../../../../src/kernel/bootstrap/attestKernelEventPorts/receiptObservingEventPort.ts';
import { TeeEventPort } from '../../../../src/kernel/bootstrap/attestKernelEventPorts/teeEventPort.ts';
import { AttestKernelSupport } from '../../../../src/kernel/bootstrap/attestKernelSupport.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { EventPort } from '../../../../src/contracts/ports/runtime/eventPort.ts';
import type { ReceiptAppendRequest } from '../../../../src/contracts/ports/receipts/receiptChainPort.ts';
import type { ActionReceipt } from '../../../../src/contracts/ports/receipts/actionReceipt.ts';

/** 造一条会话事件。 */
const eventOf = (type: SessionEvent['type'], payload: unknown, sessionId = 's-1'): SessionEvent => ({
  id: `e-${type}-${Math.random().toString(36).slice(2)}`,
  type,
  sessionId,
  timestamp: '2026-01-01T00:00:00.000Z',
  payload,
});

test('TeeEventPort：下游 emit/flush 抛错只告警，不影响其余端口', async () => {
  const seen: string[] = [];
  const flushed: string[] = [];
  const ports: EventPort[] = [
    {
      name: 'ok',
      emit: (event) => void seen.push(`ok:${event.id}`),
      flush: async () => void flushed.push('ok'),
    },
    {
      name: 'boom-emit',
      emit: () => {
        throw new Error('emit 失败');
      },
      flush: async () => {
        throw new Error('flush 失败');
      },
    },
    {
      name: 'tail',
      emit: (event) => void seen.push(`tail:${event.id}`),
      flush: async () => void flushed.push('tail'),
    },
  ];
  const tee = new TeeEventPort(ports);
  tee.emit(eventOf('system', {}));
  await tee.flush();
  assert.equal(seen.length, 2);
  assert.deepEqual(flushed, ['ok', 'tail']);
});

test('ActionReceiptRecorder：配对成功写回执；缺 callId / 无 pending / 结果 ok:false 都可辨', async () => {
  const chain = new ReceiptChain({ issuerId: 'issuer-test' });
  const recorder = new ActionReceiptRecorder(chain, true);
  recorder.observe(eventOf('tool_call', { callId: 'c1', name: 'read_file', args: { path: 'a.ts' } }));
  recorder.observe(eventOf('tool_result', { callId: 'c1', ok: true }));
  recorder.observe(eventOf('tool_call', { callId: 'c2', name: 'shell', args: { command: 'x' } }));
  recorder.observe(eventOf('tool_result', { callId: 'c2', ok: false }));
  recorder.observe(eventOf('tool_result', { ok: true }));
  recorder.observe(eventOf('tool_result', { callId: 'unknown', ok: true }));
  recorder.observe(eventOf('tool_call', { name: 'no-call-id' }));
  recorder.observe(eventOf('system', {}));
  await recorder.flush();
  assert.equal(chain.length(), 2);
});

test('ActionReceiptRecorder：toolCalls=false 时零观察', async () => {
  const chain = new ReceiptChain({ issuerId: 'issuer-off' });
  const recorder = new ActionReceiptRecorder(chain, false);
  recorder.observe(eventOf('tool_call', { callId: 'c1', name: 'read_file' }));
  recorder.observe(eventOf('tool_result', { callId: 'c1', ok: true }));
  await recorder.flush();
  assert.equal(chain.length(), 0);
});

test('ActionReceiptRecorder：待配对超上限淘汰最旧 10% 且不崩', async () => {
  const chain = new ReceiptChain({ issuerId: 'issuer-overflow' });
  const recorder = new ActionReceiptRecorder(chain, true);
  for (let index = 0; index < 2001; index += 1) {
    recorder.observe(eventOf('tool_call', { callId: `c${index}`, name: 'read_file' }));
  }
  // 最旧的 200 条应被淘汰：对 c0 的结果不再配对，对最新一条仍可配对。
  recorder.observe(eventOf('tool_result', { callId: 'c0', ok: true }));
  recorder.observe(eventOf('tool_result', { callId: 'c2000', ok: true }));
  await recorder.flush();
  assert.equal(chain.length(), 1);
});

test('ActionReceiptRecorder：追加失败与持久化失败经 flush 如实上报（不阻断事件面）', async () => {
  const failingChain = {
    append: async () => {
      throw new Error('链断');
    },
  } as unknown as ReceiptChain;
  const failing = new ActionReceiptRecorder(failingChain, true);
  failing.observe(eventOf('tool_call', { callId: 'x', name: 'read_file' }));
  failing.observe(eventOf('tool_result', { callId: 'x', ok: true }));
  await assert.rejects(failing.flush(), /链断/u);

  const persisting = new ActionReceiptRecorder(new ReceiptChain({ issuerId: 'issuer-persist' }), true, async () => {
    throw new Error('落盘失败');
  });
  persisting.observe(eventOf('tool_call', { callId: 'y', name: 'read_file' }));
  persisting.observe(eventOf('tool_result', { callId: 'y', ok: true }));
  await assert.rejects(persisting.flush(), /落盘失败/u);
});

test('ReceiptObservingEventPort：观察异常不阻断转发；flush 先等回执队列再刷内层', async () => {
  const order: string[] = [];
  const recorder = {
    observe: () => {
      throw new Error('观察失败');
    },
    flush: async () => void order.push('receipt'),
  };
  const inner: EventPort = {
    name: 'inner',
    emit: () => void order.push('emit'),
    flush: async () => void order.push('inner-flush'),
  };
  const port = new ReceiptObservingEventPort(inner, recorder as never);
  assert.equal(port.name, 'receipts:inner');
  port.emit(eventOf('system', {}));
  await port.flush();
  assert.deepEqual(order, ['emit', 'receipt', 'inner-flush']);
});

test('AttestKernelSupport：摘要/文件名/时间戳边界；未签名证书 fail-closed', async () => {
  assert.deepEqual(AttestKernelSupport.asRecord([1, 2]), {});
  assert.deepEqual(AttestKernelSupport.asRecord(null), {});
  assert.deepEqual(AttestKernelSupport.asRecord({ a: 1 }), { a: 1 });
  assert.equal(AttestKernelSupport.stringOf(''), undefined);
  assert.equal(AttestKernelSupport.stringOf('x'), 'x');

  const circular: Record<string, unknown> = {};
  circular['self'] = circular;
  assert.match(AttestKernelSupport.digestOf(circular), /^[0-9a-f]{64}$/u);

  assert.equal(AttestKernelSupport.safeFilePart('..\\weird name'), 'weird_name');
  assert.equal(AttestKernelSupport.safeFilePart('---'), 'session');
  assert.equal(AttestKernelSupport.stamp(new Date('2026-01-02T03:04:05.006Z')), '2026-01-02T03-04-05-006Z');
  assert.match(AttestKernelSupport.messageOf(new Error('boom')), /boom/u);

  await assert.rejects(
    AttestKernelSupport.signCertificate([], 's', undefined, undefined, []),
    /执行证书需要回执签名器/u,
  );
});

test('ActionReceiptRecorder：回执记录形状符合 chain 契约；持久化回调成功路径', async () => {
  const appended: ReceiptAppendRequest[] = [];
  const persisted: ActionReceipt[] = [];
  const chain = {
    append: async (request: ReceiptAppendRequest): Promise<ActionReceipt> => {
      appended.push(request);
      return { id: 'r1' } as unknown as ActionReceipt;
    },
  } as unknown as ReceiptChain;
  const recorder = new ActionReceiptRecorder(chain, true, async (receipt) => {
    persisted.push(receipt);
  });
  recorder.observe(eventOf('tool_call', { callId: 'z', name: 'edit', args: { path: 'a.ts' } }, 'sess-z'));
  recorder.observe(eventOf('tool_result', { callId: 'z', ok: true }, 'sess-z'));
  await recorder.flush();
  assert.equal(appended.length, 1);
  assert.equal(appended[0]?.sessionId, 'sess-z');
  assert.equal(appended[0]?.action.kind, 'tool_call');
  assert.equal(appended[0]?.action.toolName, 'edit');
  assert.match(String(appended[0]?.action.argsDigest), /^[0-9a-f]{64}$/u);
  assert.equal(persisted.length, 1, '持久化回调必须收到回执');
});

test('回执先于转发，关键失败同步返回，回放不再次观察，落链失败不伪报冲刷成功', async () => {
  const order: string[] = [];
  const refused = new Error('观察被拒绝');
  const observer = {
    observe: (event: SessionEvent) => {
      order.push(event.type);
      if (event.type === 'tool_call') throw refused;
    },
    flush: async () => { order.push('receipt-flush'); throw refused; },
  };
  const port = new ReceiptObservingEventPort({
    name: 'listener', emit: () => { order.push('emit'); }, replay: () => { order.push('replay'); },
    flush: async () => { order.push('inner-flush'); },
  }, observer);
  const recorder = new SessionRecorder(new AppendOnlyEventLog(), port, 's');
  recorder.system('before');
  assert.throws(() => recorder.toolCall('c', 'read_file', {}), (error: unknown) => error instanceof Error && error.cause === refused);
  port.replay(eventOf('tool_call', {}));
  await assert.rejects(port.flush(), error => error instanceof Error && error.cause === refused);
  assert.deepEqual(order, ['system', 'emit', 'tool_call', 'replay', 'receipt-flush']);
});
