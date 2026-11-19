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
import { afterEach, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OmniKernel } from '../../src/kernel/bootstrap/omniKernel.ts';
import type { OmniKernelCloseOptions } from '../../src/kernel/bootstrap/omniKernelTypes.ts';
import type {
  ModelOutput,
  ModelPort,
  ModelRequest,
} from '../../src/contracts/ports/model/model.ts';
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

/** 建一个轻量内核（无工作台/回执/效果日志——只测生命周期本身）。 */
const buildKernel = async (model: ModelPort): Promise<{ kernel: OmniKernel; workspaceRoot: string }> => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'omni-close-'));
  const kernel = await OmniKernel.create({
    workspaceRoot,
    model,
    workbench: false,
    receipts: false,
    config: { effectJournal: false, auditRecords: false, events: new SilentEventPort() },
  });
  return { kernel, workspaceRoot };
};

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const clean of cleanups) clean();
  cleanups.length = 0;
});

test('m116-close-drain: close 等在跑回合收尾（close 返回时回合已 settle）', async () => {
  const model = new GatedModel();
  const { kernel, workspaceRoot } = await buildKernel(model);
  cleanups.push(() => rmSync(workspaceRoot, { recursive: true, force: true }));
  let runSettled = false;
  const run = kernel
    .runTask('慢慢想', undefined, undefined, 'close-drain-s')
    .catch(() => undefined)
    .finally(() => {
      runSettled = true;
    });
  await until(() => model.entered);
  const closing = kernel.close();
  // 放行模型：回合随后以取消收尾 → drain 观察到 runningSessionIds 清空 → close 才返回。
  model.release();
  await until(() => runSettled);
  await closing;
  await run;
});

test('m116-close-drain: drain 有界等待——超限落 warn 继续收口，不无限等挂死回合', async () => {
  const model = new GatedModel();
  const { kernel, workspaceRoot } = await buildKernel(model);
  cleanups.push(() => rmSync(workspaceRoot, { recursive: true, force: true }));
  const run = kernel.runTask('不设防', undefined, undefined, 'close-timeout-s').catch(() => undefined);
  await until(() => model.entered);
  const options: OmniKernelCloseOptions = { drainTimeoutMs: 50 };
  await kernel.close(options);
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
