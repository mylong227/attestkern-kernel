/**
 * 浏览器观测的单条长度必须有限（2026-11-10 内存审计回归）。
 *
 * 条数有界（80 条）不等于内存有界：页面脚本可 `console.log('x'.repeat(200MB))`，
 * 一条就足以把宿主堆打穿，`consoleOutput()` 的 join 还会再翻一倍。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { BrowserObservations } from '../../src/kernel/adapters/browser/browserObservations.ts';

test('超长 console 单条被裁剪，输出长度有界', () => {
  const observations = new BrowserObservations();
  observations.console({ args: [{ value: 'x'.repeat(10_000_000) }] });
  const output = observations.consoleOutput();
  assert.ok(output.length <= 2_100, `单条必须裁剪（实际 ${String(output.length)} 字符）`);
  assert.match(output, /单条已截断/u);
});

test('超长网络失败原因同样被裁剪', () => {
  const observations = new BrowserObservations();
  observations.networkFailure({ errorText: 'y'.repeat(1_000_000) });
  assert.ok(observations.networkOutput().length <= 2_100);
});
