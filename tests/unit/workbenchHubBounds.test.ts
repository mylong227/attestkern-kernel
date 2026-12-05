/**
 * 工作台事件枢纽的内存缓冲必须有界（2026-11-10 内存审计回归）。
 *
 * 背景：`WorkbenchHub` 是长驻 UI 进程的事件中转，旧实现只有「每会话 10k 条」上限，
 * 而**会话数本身无上限** ⇒ 每开过一个会话就永久保留一段缓冲，内存随历史会话数增长
 * （工具结果正文可达 MB 级）。本文件钉住：
 *  A. 逐会话上限仍按条裁剪（丢最旧）；
 *  B. 全局总条数硬上限：超限按 LRU 淘汰**空闲**会话的整段缓冲；
 *  C. 有订阅者/挂起提问的会话不被淘汰；全部活跃时从当前会话头部丢最旧（仍不超上限）；
 *  D. 退订后会话重新变为可淘汰；无空闲可淘汰时新会话不缓冲（事件仍可经 storage 回放）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { SessionEvent } from '../../src/index.ts';
import { WorkbenchHub } from '../../src/kernel/workbench/workbenchHub.ts';

/** 造一条会话事件。 */
const evOf = (sessionId: string, seq: number): SessionEvent => ({
  id: `${sessionId}-${String(seq)}`,
  type: 'user',
  sessionId,
  timestamp: `2026-11-10T00:00:${String(seq).padStart(2, '0')}Z`,
  seq,
  payload: { content: `第 ${String(seq)} 条` },
});

/** 连续发 n 条事件。 */
const emitMany = (hub: WorkbenchHub, sessionId: string, n: number, from = 1): void => {
  for (let seq = from; seq < from + n; seq += 1) hub.emit(evOf(sessionId, seq));
};

test('逐会话上限：缓冲只保留最新 N 条，全局记账同步扣减', () => {
  const hub = new WorkbenchHub({ bufferLimit: 3 });
  emitMany(hub, 's1', 5);
  assert.deepEqual(hub.eventsOf('s1').map((e) => e.seq), [3, 4, 5]);
  assert.equal(hub.bufferedEventCount(), 3);
});

test('订阅者抛错不得中断扇出，也不得把异常抛回事件产生方', () => {
  const hub = new WorkbenchHub({ bufferLimit: 3 });
  const received: number[] = [];
  hub.subscribe('s-throw', () => { throw new Error('listener boom'); });
  hub.subscribe('s-throw', (event) => { received.push(event.seq ?? -1); });
  assert.doesNotThrow(() => hub.emit(evOf('s-throw', 1)));
  assert.deepEqual(received, [1], '后续订阅者仍应收到事件');
});

test('全局上限：超限按 LRU 淘汰空闲会话的整段缓冲', () => {
  let tick = 0;
  const hub = new WorkbenchHub({
    bufferLimit: 100,
    maxBufferedEvents: 6,
    nowMs: () => {
      tick += 1;
      return tick;
    },
  });
  emitMany(hub, 's1', 3);
  emitMany(hub, 's2', 3);
  emitMany(hub, 's3', 3);
  assert.equal(hub.eventsOf('s1').length, 0, '最久未活动的空闲会话被淘汰');
  assert.equal(hub.eventsOf('s2').length, 3, '较新会话保留');
  assert.equal(hub.eventsOf('s3').length, 3, '当前会话保留');
  assert.ok(hub.bufferedEventCount() <= 6, `总条数必须 ≤ 6（实际 ${String(hub.bufferedEventCount())}）`);
  assert.equal(hub.sessionInfos().length, 3, '注册表仍保留会话（列表不因淘汰消失）');
});

test('活跃会话不被淘汰：有订阅者时保留缓冲，超限只淘汰其它空闲会话', () => {
  const hub = new WorkbenchHub({ bufferLimit: 100, maxBufferedEvents: 6 });
  const seen: SessionEvent[] = [];
  const off = hub.subscribe('s1', (event) => seen.push(event));
  emitMany(hub, 's1', 2);
  emitMany(hub, 's2', 2);
  emitMany(hub, 's3', 2);
  emitMany(hub, 's4', 2);
  assert.equal(hub.eventsOf('s1').length, 2, '被订阅的会话不得被淘汰');
  assert.equal(seen.length, 2, '订阅者始终收到事件');
  assert.ok(hub.bufferedEventCount() <= 6);
  off();
});

test('全部会话都活跃且预算已满：从当前会话头部丢最旧，仍不超上限', () => {
  const hub = new WorkbenchHub({ bufferLimit: 100, maxBufferedEvents: 4 });
  const off1 = hub.subscribe('s1', () => undefined);
  const off2 = hub.subscribe('s2', () => undefined);
  emitMany(hub, 's1', 3);
  emitMany(hub, 's2', 3);
  assert.ok(hub.bufferedEventCount() <= 4, `总条数必须 ≤ 4（实际 ${String(hub.bufferedEventCount())}）`);
  assert.equal(hub.eventsOf('s1').length, 3, '先写入的活跃会话不被整段淘汰');
  assert.deepEqual(hub.eventsOf('s2').map((e) => e.seq), [3], '当前会话丢最旧、只保留最新一条');
  off1();
  off2();
});

test('退订后会话重新可淘汰', () => {
  const hub = new WorkbenchHub({ bufferLimit: 100, maxBufferedEvents: 4 });
  const off = hub.subscribe('s1', () => undefined);
  emitMany(hub, 's1', 2);
  off();
  emitMany(hub, 's2', 2);
  emitMany(hub, 's3', 2);
  assert.equal(hub.eventsOf('s1').length, 0, '退订后 s1 不再是活跃会话，可被 LRU 淘汰');
  assert.ok(hub.bufferedEventCount() <= 4);
});

test('无空闲会话可淘汰时：新会话不缓冲（事件仍计入注册表）', () => {
  const hub = new WorkbenchHub({ bufferLimit: 100, maxBufferedEvents: 2 });
  const off = hub.subscribe('s1', () => undefined);
  emitMany(hub, 's1', 2);
  hub.emit(evOf('s2', 1));
  assert.equal(hub.eventsOf('s2').length, 0, '预算已满且全部活跃 → 不为新会话分配缓冲');
  assert.equal(hub.bufferedEventCount(), 2);
  assert.ok(
    hub.sessionInfos().some((info) => info.sessionId === 's2'),
    '新会话仍登记到会话列表',
  );
  off();
});

test('会话注册表上限：空闲会话按 LRU 淘汰（连同缓冲）', () => {
  const hub = new WorkbenchHub({ maxSessions: 3 });
  for (let i = 0; i < 10; i += 1) {
    hub.emit(evOf(`s-${String(i)}`, 1));
  }
  assert.ok(hub.sessionInfos().length <= 3, `注册表必须 ≤ 3（实际 ${String(hub.sessionInfos().length)}）`);
  assert.ok(
    hub.sessionInfos().some((info) => info.sessionId === 's-9'),
    '最新会话必须保留',
  );
  assert.equal(hub.eventsOf('s-0').length, 0, '最旧会话的缓冲随条目一起淘汰');
});
