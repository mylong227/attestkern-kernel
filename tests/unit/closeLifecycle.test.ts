/**
 * M116 close 生命周期收口的回归（R20 好用收口轮）。
 *
 * 被改的形态：`closeOnce` 在 `cancelCurrentRun('shutdown')` 后**立即**关 MCP/flush 回执/
 * 冲刷事件——被取消回合的收尾（CancelledError 松绑、尾部事件落盘、回执入链）是异步的，
 * 宿主 `await close(); process.exit()` 会截断尾部持久化。
 *
 * 本测试钉住四件事（判据 `m116-close-drain`）：
 * ① close 前**在跑回合被取消并等收尾**——close 返回时该回合已 settle（drain 生效）；
 * ② drain 是**有界等待**：`drainTimeoutMs` 超限后落 warn 继续收口（不无限等挂死回合）；
 * ③ close 后 `runTask` 明确报错「内核已关闭」（不落半初始化回合）；
 * ④ close 幂等语义保持（两次调用同一 promise；带选项的首次调用决定 drain 上限）。
 */
import assert from 'node:assert/strict';
import { afterEach, test, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AttestKernel } from '../../src/kernel/bootstrap/attestKernel.ts';
import type { AttestKernelCloseOptions } from '../../src/kernel/bootstrap/attestKernelTypes/attestKernelCloseOptions.ts';
import { MemoryStorage } from '../../src/kernel/adapters/storage/memoryStorage.ts';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';
import type {
  ModelOutput,
  ModelPort,
  ModelRequest,
} from '../../src/contracts/ports/model/model.ts';
import { RequiredObserverError } from '../../src/contracts/errors/requiredObserverError.ts';
import { ReceiptObservingEventPort } from '../../src/kernel/bootstrap/attestKernelEventPorts/receiptObservingEventPort.ts';
import { TeeEventPort } from '../../src/kernel/bootstrap/attestKernelEventPorts/teeEventPort.ts';
import type { EventPort } from '../../src/contracts/ports/runtime/eventPort.ts';
import { SilentEventPort } from '../../src/kernel/adapters/event/silentEventPort.ts';

/** 可被测试放行的假模型：generate 挂起在 gate 上，忽略取消信号（模拟慢上游）。 */
class GatedModel implements ModelPort {
  public readonly name = 'gated-model';
  /** generate 已进入（测试轮询「回合在模型调用中」）。 */
  public entered = false;
  /** 测试放行门：resolve 前 generate 恒挂起。 */
  private gate: (() => void) | undefined = undefined;

  /** 测试放行（回合得以收尾）。 */
  public release(): void {
    const open = this.gate;
    this.gate = undefined;
    open?.();
  }

  public async generate(_request: ModelRequest): Promise<ModelOutput> {
    this.entered = true;
    await new Promise<void>((resolve) => {
      this.gate = resolve;
    });
    return { text: 'done' };
  }
}

/** 轮询等待条件成立（最多 timeoutMs；超时即断言失败）。 */
const until = async (condition: () => boolean, timeoutMs = 2_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() >= deadline) {
      assert.ok(condition(), 'until: 条件在时限内未成立');
      return;
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
};

/** 延迟 N 毫秒再透传的存储（压测 review-r20 P2-4 的 reserve→open 加载窗口）。 */
class SlowLoadStorage extends MemoryStorage {
  private readonly delayMs: number;
  public constructor(delayMs: number) {
    super();
    this.delayMs = delayMs;
  }
  public override async load(sessionId: string): Promise<readonly SessionEvent[]> {
    await new Promise<void>((resolve) => setTimeout(resolve, this.delayMs));
    return super.load(sessionId);
  }
}

/** 建一个轻量内核（无工作台/回执/效果日志——只测生命周期本身）。 */
const buildKernel = async (
  model: ModelPort,
  storage?: InstanceType<typeof MemoryStorage>,
  events: EventPort = new SilentEventPort(),
): Promise<{ kernel: AttestKernel; workspaceRoot: string }> => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'attestkern-close-'));
  const kernel = await AttestKernel.create({
    workspaceRoot,
    model,
    workbench: false,
    receipts: false,
    ...(storage === undefined ? {} : { storage: storage as never }),
    config: { effectJournal: false, auditRecords: false, events },
  });
  return { kernel, workspaceRoot };
};

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const clean of cleanups) clean();
  cleanups.length = 0;
});

/** 在飞判据：drain 契约的语义面——close 解析时刻，running 与 reserve 两表必须都空。 */
const inFlightNow = (kernel: AttestKernel): number =>
  kernel.agent.runningSessionIds().length + kernel.agent.reservedSessionIds().length;

test.each(['complete', 'required', 'generic'])('总时限耗尽后仍尝试清理，迟到结果不改写关闭报告 %s', async outcome => {
  const flush = vi.fn(async () => {
    if (outcome === 'required') throw new RequiredObserverError('flush', new Error('offline'));
    if (outcome === 'generic') throw new Error('offline');
  });
  const { kernel, workspaceRoot } = await buildKernel(new GatedModel(), undefined, { name: 'drain', emit: () => undefined, flush });
  cleanups.push(() => rmSync(workspaceRoot, { recursive: true, force: true }));
  assert.equal(kernel.shutdownReport().state, 'open');
  await assert.rejects(kernel.close({ timeoutMs: 0 }), { code: 'INVALID_ARGUMENT' });
  await assert.rejects(kernel.close({ drainTimeoutMs: Number.NaN }), { code: 'INVALID_ARGUMENT' });
  assert.equal(kernel.shutdownReport().state, 'open');
  assert.equal(typeof kernel.runtime.dispose, 'function');
  const runtime = kernel.runtime as { dispose: NonNullable<typeof kernel.runtime.dispose> };
  const dispose = runtime.dispose.bind(runtime);
  const pending = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  const call = vi.spyOn(runtime, 'dispose').mockImplementation(() => {
    entered.resolve();
    return pending.promise;
  });
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  try {
    const closing = kernel.close({ timeoutMs: 100 });
    assert.equal(closing, kernel.close());
    assert.equal(kernel.shutdownReport().state, 'closing');
    await entered.promise;
    await vi.advanceTimersByTimeAsync(99);
    assert.equal(kernel.shutdownReport().state, 'closing');
    await vi.advanceTimersByTimeAsync(1);
    await closing;
    assert.equal(call.mock.calls.length, 1);
    const report = kernel.shutdownReport();
    assert.equal(report.state, 'partial');
    assert.equal(report.steps.lsp, 'timeout');
    assert.equal(flush.mock.calls.length, 1);
    assert.equal(report.steps.events, 'unconfirmed');
    assert.equal(report.auditConfirmed, false);
    pending.resolve();
    await kernel.close();
    assert.deepEqual(kernel.shutdownReport(), report);
  } finally {
    vi.useRealTimers();
    pending.resolve();
    call.mockRestore();
    await dispose();
  }
});

test('历史和刷新阶段的必需观察者错误不能被可选通知吞掉', async () => {
  const failed = new RequiredObserverError('observe', new Error('offline'));
  const tee = new TeeEventPort([{ name: 'required', emit: () => undefined,
    historyChanged: () => { throw failed; }, flush: async () => Promise.reject(failed) }]);
  assert.throws(() => tee.historyChanged('s'), failed);
  await assert.rejects(tee.flush(), { code: 'VERIFICATION_FAILED' });
  const receipts = new ReceiptObservingEventPort(tee, { observe: () => undefined, flush: async () => undefined });
  await assert.rejects(receipts.flush(true), { code: 'VERIFICATION_FAILED' });
});

test('单个普通事件端口拒绝刷新也应保留原异常，不能把失败记作正常关闭', async () => {
  const offline = new Error('offline');
  const { kernel, workspaceRoot } = await buildKernel(new GatedModel(), undefined, {
    name: 'ordinary', emit: () => undefined, flush: async () => Promise.reject(offline),
  });
  cleanups.push(() => rmSync(workspaceRoot, { recursive: true, force: true }));
  await assert.rejects(kernel.close({ requireAudit: true }), (error: Error) =>
    error.cause instanceof AggregateError && error.cause.errors.some((item: Error) => item.cause === offline));
  assert.equal(kernel.shutdownReport().steps.events, 'failed');
});

test('多路事件出口逐一通知，嵌套刷新失败进入关闭报告和错误原因', async () => {
  const flush = vi.fn(async () => undefined);
  const historyChanged = vi.fn();
  const failure = new Error('observer');
  const ports = new TeeEventPort([
    new TeeEventPort([{ name: 'fault', emit: () => undefined,
      historyChanged: () => { throw failure; }, flush: async () => Promise.reject(failure) }]),
    { name: 'next', emit: () => undefined, flush, historyChanged },
  ]);
  ports.historyChanged('s');
  assert.deepEqual(historyChanged.mock.calls, [['s']]);
  const { kernel, workspaceRoot } = await buildKernel(new GatedModel(), undefined, ports);
  cleanups.push(() => rmSync(workspaceRoot, { recursive: true, force: true }));
  await assert.rejects(kernel.close({ requireAudit: true }), (error: Error) =>
    error.cause instanceof AggregateError && error.cause.errors.length > 0);
  assert.equal(kernel.shutdownReport().steps.events, 'failed');
  assert.equal(flush.mock.calls.length, 1);
});

test('未配置审计时强制关闭不能静默成功', async () => {
  const { kernel, workspaceRoot } = await buildKernel(new GatedModel());
  cleanups.push(() => rmSync(workspaceRoot, { recursive: true, force: true }));
  const result = kernel.close({ requireAudit: true });
  await assert.rejects(result, { code: 'VERIFICATION_FAILED' });
  assert.equal(result, kernel.close());
  assert.equal(kernel.shutdownReport().steps.receipts, 'not-configured');
});

test('m116-close-drain: close 等在跑回合收尾（契约钉板：close 解析时在飞表必空）', async () => {
  const model = new GatedModel();
  const { kernel, workspaceRoot } = await buildKernel(model);
  cleanups.push(() => rmSync(workspaceRoot, { recursive: true, force: true }));
  // review-r20 P1-3：旧写法「独立 await runSettled 再 await closing」删掉 drain 仍绿。
  // 序钉板在并行负载下有固有竞态（「表清空」与「promise settle」之间是微任务间隙，drain 的
  // 50ms 轮询可以合法落在其间）——故钉 drain 的**语义不变量**：close 解析时刻在飞表必空。
  let closeResolvedInFlight = -1;
  const run = kernel.runTask('慢慢想', undefined, undefined, 'close-drain-s').catch(() => undefined);
  await until(() => model.entered);
  const closing = kernel.close().then(() => {
    closeResolvedInFlight = inFlightNow(kernel);
  });
  // 放行模型：回合随后以取消收尾 → drain 观察到在飞清空 → close 才返回。
  model.release();
  await run;
  await closing;
  assert.equal(closeResolvedInFlight, 0);
});

test('m116-close-drain: drain 双表轮询——reserve→open 加载窗口也在等待范围（review-r20 P2-4）', async () => {
  const model = new GatedModel();
  const storage = new SlowLoadStorage(120);
  const { kernel, workspaceRoot } = await buildKernel(model, storage);
  cleanups.push(() => rmSync(workspaceRoot, { recursive: true, force: true }));
  // 先落一个有历史的会话（resume 才走 hydrate——run 模式不加载存档，窗口不可观测）；
  // 首回合走 GatedModel——进入后放行，别让它挂死。
  const first = kernel.runTask('初次', undefined, undefined, 'close-reserve-s').catch(() => undefined);
  await until(() => model.entered);
  model.release();
  await first;
  const resumed = kernel.resume('close-reserve-s', '再想想').catch(() => undefined);
  // 此刻回合处于 reserve→open 的存档加载窗口（SlowLoadStorage.load 挂 120ms）——
  // close 立刻发起：drain 必须把这段窗口算进在飞（否则 close 先于回合收尾返回）。
  await until(() => kernel.agent.reservedSessionIds().length > 0);
  let closeResolvedInFlight = -1;
  const closing = kernel.close().then(() => {
    closeResolvedInFlight = inFlightNow(kernel);
  });
  model.release();
  await resumed;
  await closing;
  assert.equal(closeResolvedInFlight, 0);
});

test('m116-close-drain: drain 有界等待——超限落 warn 继续收口，不无限等挂死回合', async () => {
  const model = new GatedModel();
  const { kernel, workspaceRoot } = await buildKernel(model);
  cleanups.push(() => rmSync(workspaceRoot, { recursive: true, force: true }));
  let settled = false;
  const run = kernel
    .runTask('不设防', undefined, undefined, 'close-timeout-s')
    .catch(() => undefined)
    .finally(() => { settled = true; });
  await until(() => model.entered);
  const options: AttestKernelCloseOptions = { drainTimeoutMs: 50 };
  await kernel.close(options);
  assert.equal(settled, false, '超时放弃收口后回合不应已完成');
  // close 已返回（超时放弃），回合还挂起——放行后照常以取消收尾（无泄漏）。
  model.release();
  await run;
});

test('m116-close-drain: close 后 runTask 报错点名「内核已关闭」', async () => {
  const model = new GatedModel();
  const { kernel, workspaceRoot } = await buildKernel(model);
  cleanups.push(() => rmSync(workspaceRoot, { recursive: true, force: true }));
  await kernel.close({ drainTimeoutMs: 0 });
  await assert.rejects(kernel.runTask('x'), (error: Error) => error.message.includes('内核已关闭'));
});

test('m116-close-drain: close 幂等保持（两次调用同一收口 promise）', async () => {
  const model = new GatedModel();
  const { kernel, workspaceRoot } = await buildKernel(model);
  cleanups.push(() => rmSync(workspaceRoot, { recursive: true, force: true }));
  const first = kernel.close({ drainTimeoutMs: 0 });
  const second = kernel.close();
  assert.equal(first, second);
  await first;
});
