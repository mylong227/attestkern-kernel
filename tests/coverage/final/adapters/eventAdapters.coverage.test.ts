/**
 * final 收口 · `src/kernel/adapters/event/**`：扇出 / 静默 / 控制台三个事件端口的全部语句与分支。
 *
 * 全部注入桩：成员端口用本地记录器，控制台端口只对 `process.stderr.write` 打桩，
 * 不触真实网络、子进程或持久化。
 */
import assert from 'node:assert/strict';
import { afterEach, test, vi } from 'vitest';

import { CompositeEventPort } from '../../../../src/kernel/adapters/event/compositeEventPort.ts';
import { ConsoleEventPort } from '../../../../src/kernel/adapters/event/consoleEventPort.ts';
import { SilentEventPort } from '../../../../src/kernel/adapters/event/silentEventPort.ts';
import type { SessionEvent } from '../../../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type { EventPort } from '../../../../src/contracts/ports/runtime/eventPort.ts';

const sampleEvent: SessionEvent = {
  id: 'evt-1',
  type: 'assistant',
  sessionId: 'sess-1',
  timestamp: '2026-01-01T00:00:00.000Z',
  payload: { text: 'hi' },
};

afterEach(() => {
  vi.restoreAllMocks();
});

/** 记录接收事件的成员端口；可配置 emit/flush 抛错。 */
class RecordingPort implements EventPort {
  public readonly name: string;
  public readonly seen: SessionEvent[] = [];
  public flushes = 0;
  public readonly onEmit: (() => void) | undefined;
  public readonly onFlush: (() => void) | undefined;

  public constructor(name: string, onEmit?: () => void, onFlush?: () => void) {
    this.name = name;
    this.onEmit = onEmit;
    this.onFlush = onFlush;
  }

  public emit(event: SessionEvent): void {
    this.seen.push(event);
    this.onEmit?.();
  }

  public async flush(): Promise<void> {
    this.flushes += 1;
    this.onFlush?.();
  }
}

/** 无 flush 能力的成员端口（验证组合端口跳过可选冲刷）。 */
class EmitOnlyPort implements EventPort {
  public readonly name = 'emit-only';
  public readonly seen: SessionEvent[] = [];

  public emit(event: SessionEvent): void {
    this.seen.push(event);
  }
}

test('CompositeEventPort：名称按成员名拼接，事件按序扇出（含无 flush 成员）', async () => {
  const first = new RecordingPort('first');
  const second = new EmitOnlyPort();
  const port = new CompositeEventPort([first, second]);
  assert.equal(port.name, 'composite:first+emit-only');

  port.emit(sampleEvent);
  assert.deepEqual(first.seen, [sampleEvent]);
  assert.deepEqual(second.seen, [sampleEvent]);

  // 无 flush 的成员被跳过，不抛错。
  await port.flush();

  const empty = new CompositeEventPort([]);
  assert.equal(empty.name, 'composite:');
  empty.emit(sampleEvent);
  await empty.flush();
});

test('CompositeEventPort：单个成员 emit/flush 抛错只吞掉，其余成员照常收到', async () => {
  const brokenEmit = new RecordingPort('broken-emit', () => {
    throw new Error('sink down');
  });
  const healthy = new RecordingPort('healthy');
  const port = new CompositeEventPort([brokenEmit, healthy]);
  port.emit(sampleEvent);
  assert.deepEqual(healthy.seen, [sampleEvent], '异常成员不拖累后续成员');

  const brokenFlush = new RecordingPort('broken-flush', undefined, () => {
    throw new Error('flush boom');
  });
  const flushed = new RecordingPort('flushed');
  const flushPort = new CompositeEventPort([brokenFlush, flushed]);
  await flushPort.flush();
  assert.equal(brokenFlush.flushes, 1);
  assert.equal(flushed.flushes, 1, '异常成员之后的成员仍被冲刷');
});

test('SilentEventPort：丢弃事件且不产生任何输出', () => {
  const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  const port = new SilentEventPort();
  assert.equal(port.name, 'silent');
  port.emit(sampleEvent);
  assert.equal(write.mock.calls.length, 0);
});

test('ConsoleEventPort：JSON 单行写入 stderr，不与 stdout 混流', () => {
  const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  const port = new ConsoleEventPort();
  assert.equal(port.name, 'console');
  port.emit(sampleEvent);
  assert.equal(write.mock.calls.length, 1);
  assert.equal(write.mock.calls[0]?.[0], `${JSON.stringify(sampleEvent)}\n`);
});
