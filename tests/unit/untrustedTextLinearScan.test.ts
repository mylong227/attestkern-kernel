/**
 * CR4（R4/p17-1）：`web_fetch` 的 HTML/PDF 提取必须是**线性扫描**，畸形输入不得挂死。
 *
 * 旧实现用可回溯正则：`<a\b[^>]*?href=…`、`<[^>]*>`、`stream\r?\n([\s\S]*?)\r?\nendstream`、
 * `\((?:\\.|[^\\()])*\)\s*Tj`。第三方页面/PDF 只要给出「有 `<` 没有 `>`」「有 `(` 没有 `)`」，
 * 引擎就逐位回溯，单份输入即可把事件循环挂死（不可取消）。
 *
 * 判据：同一输入在毫秒级返回（若退回超线性，用例会直接超时挂住——这正是要防的形态）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { HtmlToText } from '../../src/kernel/adapters/tool/web/htmlToText.ts';
import { PdfTextExtractor } from '../../src/kernel/adapters/tool/web/pdfTextExtractor.ts';

/** 畸形输入规模：超线性实现在这个量级必然超时（平方级 ≈ 4×10^10 步）。 */
const SIZE = 200_000;

/** 线性实现的宽松上限（远小于用例超时，又能识别平方级）。 */
const BUDGET_MS = 1_500;

/** 计时执行并返回耗时。 */
const timed = (run: () => unknown): number => {
  const started = performance.now();
  run();
  return performance.now() - started;
};

test('CR4/p17-1：未闭合的 `<a href="…` 在毫秒级返回（不再逐位回溯）', () => {
  const html = `<a href="${'a'.repeat(SIZE)}`;
  let text = '';
  const elapsed = timed(() => {
    text = HtmlToText.convert(html);
  });
  assert.ok(elapsed < BUDGET_MS, `HTML 提取耗时 ${String(Math.round(elapsed))}ms`);
  assert.equal(typeof text, 'string');
});

test('CR4/p17-1：大量孤立 `<` / 未闭合标签同样线性返回', () => {
  const html = `${'<'.repeat(SIZE)}x${'<div '.repeat(SIZE)}`;
  const elapsed = timed(() => HtmlToText.convert(html));
  assert.ok(elapsed < BUDGET_MS, `HTML 提取耗时 ${String(Math.round(elapsed))}ms`);
});

test('CR4/p17-1：未闭合的 PDF 字面量 `(` 线性返回（Tj 不再回溯）', () => {
  const pdf = Buffer.from(`stream\n${'('.repeat(SIZE)}\nendstream`, 'latin1');
  let text = '';
  const elapsed = timed(() => {
    text = PdfTextExtractor.extract(pdf);
  });
  assert.ok(elapsed < BUDGET_MS, `PDF 提取耗时 ${String(Math.round(elapsed))}ms`);
  assert.equal(text, '');
});

test('CR4/p17-1：未闭合的 PDF 数组 `[` 与缺失 endstream 都线性返回', () => {
  const array = Buffer.from(`stream\n${'['.repeat(SIZE)}${'(a) Tj'.repeat(100)}\nendstream`, 'latin1');
  const missingEnd = Buffer.from(`stream\n${'(x) Tj'.repeat(SIZE)}`, 'latin1');
  const elapsed = timed(() => {
    PdfTextExtractor.extract(array);
    PdfTextExtractor.extract(missingEnd);
  });
  assert.ok(elapsed < BUDGET_MS, `PDF 提取耗时 ${String(Math.round(elapsed))}ms`);
});

test('CR4/p17-1：线性化后常规提取结果不变（回归对照）', () => {
  assert.ok(
    HtmlToText.convert('<h1>标题</h1><p>正文 <a href="https://example.com">链接</a></p>').includes(
      '# 标题',
    ),
  );
  const pdf = Buffer.from('stream\nBT (Hello) Tj [(A) -1 (B)] TJ ET\nendstream', 'latin1');
  assert.equal(PdfTextExtractor.extract(pdf), 'Hello A B');
});
