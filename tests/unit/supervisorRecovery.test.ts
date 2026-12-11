/**
 * 监督内核恢复性（2026-12-11 CR P1-2）。
 *
 * 现场缺陷：`safe/locked` 后危险工具被 `intercept` 直接拒绝，被拒调用**不产生新样本**，
 * 失败窗口永久停在失败上 ⇒ 4 次 shell 超时即可让全进程所有会话的写类工具永久被拒。
 * 修法：失败样本有有效期（冷却），过期后旧失败不再计入模式，下一次调用成为探测；
 * 探测失败立刻刷新样本并重新收紧。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { SupervisorKernel } from '../../src/kernel/supervisor/supervisorKernel.ts';

const COOLDOWN = 60_000;

const kernelOf = (clock: { now: number }): SupervisorKernel =>
  new SupervisorKernel({
    hazardousTools: ['shell', 'write_file'],
    recoveryCooldownMs: COOLDOWN,
    now: () => clock.now,
  });

test('连续失败进入 safe 后，冷却未到仍拒绝危险工具', () => {
  const clock = { now: 1_000_000 };
  const kernel = kernelOf(clock);
  for (let index = 0; index < 4; index += 1) kernel.report('shell', 'failure', '命令超时');
  assert.equal(kernel.mode(), 'safe');
  clock.now += COOLDOWN - 1;
  assert.match(kernel.intercept('write_file') ?? '', /监督内核/u);
});

test('冷却到期后自动回升，写类工具恢复可用（不再永久自锁）', () => {
  const clock = { now: 1_000_000 };
  const kernel = kernelOf(clock);
  for (let index = 0; index < 4; index += 1) kernel.report('shell', 'failure', '命令超时');
  assert.equal(kernel.mode(), 'safe');
  clock.now += COOLDOWN + 1;
  assert.equal(kernel.intercept('write_file'), undefined, '冷却到期后应放行一次探测');
  assert.equal(kernel.mode(), 'nominal');
});

test('探测失败立刻重新收紧（fail-closed 方向不变）', () => {
  const clock = { now: 1_000_000 };
  const kernel = kernelOf(clock);
  for (let index = 0; index < 4; index += 1) kernel.report('shell', 'failure', '命令超时');
  clock.now += COOLDOWN + 1;
  assert.equal(kernel.intercept('write_file'), undefined);
  // 探测失败：本次失败刷新样本，不再被当作「过期失败」忽略。
  kernel.report('write_file', 'failure', '探测也失败');
  assert.notEqual(kernel.mode(), 'nominal');
  for (let index = 0; index < 3; index += 1) kernel.report('write_file', 'failure', '继续失败');
  assert.equal(kernel.mode(), 'safe');
  assert.match(kernel.intercept('write_file') ?? '', /监督内核/u);
});

test('失败样本过期不影响成功样本的形状（快照仍如实给出窗口计数）', () => {
  const clock = { now: 1_000_000 };
  const kernel = kernelOf(clock);
  kernel.report('shell', 'failure', '超时');
  clock.now += COOLDOWN + 1;
  const snapshot = kernel.snapshot();
  assert.equal(snapshot.entries.length, 1);
  assert.equal(snapshot.entries[0]?.failures, 1);
  assert.equal(kernel.intercept('shell'), undefined);
});
