/**
 * 覆盖补测：`util/` 纯函数——本征谱 / 有界并行映射 / PDF 文本提取。
 *
 * 无网络；PDF 用例在内存里合成最小 PDF（含 FlateDecode 与损坏流），不读真实文件。
 */
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import { expect, test } from 'vitest';

import { EigenSpectrum, RESONANCE_BINS } from '../../../../src/kernel/context/eigenSpectrum.ts';
import { ParallelMap } from '../../../../src/kernel/autonomy/parallelMap.ts';
import { PdfTextExtractor } from '../../../../src/kernel/adapters/tool/web/pdfTextExtractor.ts';

test('EigenSpectrum.fnv1a：确定性 32 位无符号整数', () => {
  const engine = new EigenSpectrum();
  const first = engine.fnv1a('attestkern-harness');
  assert.equal(engine.fnv1a('attestkern-harness'), first);
  assert.equal(Number.isInteger(first), true);
  assert.ok(first >= 0 && first < 2 ** 32);
  assert.notEqual(engine.fnv1a('attestkern-harness'), engine.fnv1a('attestkern-harness!'));
  assert.equal(engine.fnv1a(''), 2166136261);
});

test('EigenSpectrum.tokenizeChunks：小写化并剔空白/标点，逐字符', () => {
  const engine = new EigenSpectrum();
  assert.deepEqual(engine.tokenizeChunks('Hello, 世界!'), ['h', 'e', 'l', 'l', 'o', '世', '界']);
  assert.deepEqual(engine.tokenizeChunks('  \n\t，。'), []);
});

test('EigenSpectrum.eigenSpectrum：bin 数正确、L2 归一、空文本全零、同文同谱', () => {
  const engine = new EigenSpectrum();
  const spectrum = engine.eigenSpectrum('hello world', 32);
  assert.equal(spectrum.bins, 32);
  assert.equal(spectrum.values.length, 32);
  const norm = Math.sqrt(spectrum.values.reduce((sum, value) => sum + value * value, 0));
  assert.ok(Math.abs(norm - 1) < 1e-9, `L2 norm 应为 1，实际 ${norm}`);
  assert.deepEqual(spectrum.values, engine.eigenSpectrum('hello world', 32).values);

  const empty = engine.eigenSpectrum('', 8);
  assert.deepEqual(empty.values, new Array<number>(8).fill(0));

  const defaultBins = engine.eigenSpectrum('abc');
  assert.equal(defaultBins.bins, RESONANCE_BINS);
});

test('EigenSpectrum.spectrumFromValues：补齐/截断到 bins 且归一化', () => {
  const engine = new EigenSpectrum();
  const fitted = engine.spectrumFromValues([3, 4], 4);
  assert.deepEqual(fitted, { bins: 4, values: [0.6, 0.8, 0, 0] });
  const clipped = engine.spectrumFromValues([1, 2, 3, 4, 5], 3);
  assert.equal(clipped.values.length, 3);
  const defaultBins = engine.spectrumFromValues([5, 0]);
  assert.equal(defaultBins.bins, 2);
});

test('EigenSpectrum.resonance：同谱≈1、异谱≈0、不同长度按最短', () => {
  const engine = new EigenSpectrum();
  const a = engine.eigenSpectrum('alpha', 64);
  assert.ok(Math.abs(engine.resonance(a, a) - 1) < 1e-9);
  const b = engine.spectrumFromValues([1, 0, 0, 0]);
  const c = engine.spectrumFromValues([0, 1, 0, 0]);
  assert.ok(Math.abs(engine.resonance(b, c)) < 1e-9);
  assert.ok(
    Math.abs(
      engine.resonance(engine.spectrumFromValues([1]), engine.spectrumFromValues([1, 1])) -
        Math.SQRT1_2,
    ) < 1e-9,
    '不同长度只累计最短公共前缀',
  );
});

const delay = async (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

test('ParallelMap：并发上限归一化（非有限/小数/负值）', () => {
  assert.equal(new ParallelMap(0).concurrency(), 1);
  assert.equal(new ParallelMap(-3).concurrency(), 1);
  assert.equal(new ParallelMap(Number.NaN).concurrency(), 1);
  assert.equal(new ParallelMap(Number.POSITIVE_INFINITY).concurrency(), 1);
  assert.equal(new ParallelMap(2.7).concurrency(), 2);
  assert.equal(new ParallelMap(4).concurrency(), 4);
});

test('ParallelMap.map：结果同序、在飞数不超上限、空输入为空', async () => {
  const mapper = new ParallelMap(2);
  let active = 0;
  let peak = 0;
  const result = await mapper.map([5, 1, 3, 2], async (item) => {
    active += 1;
    peak = Math.max(peak, active);
    await delay(item);
    active -= 1;
    return item * 10;
  });
  assert.deepEqual(result, [50, 10, 30, 20]);
  assert.ok(peak <= 2, `在飞任务数不得超过并发上限（峰值 ${peak}）`);
  assert.deepEqual(await mapper.map([], async () => 1), []);
});

test('ParallelMap.map：concurrency=1 严格串行；处理器抛错整体拒绝', async () => {
  const serial = new ParallelMap(1);
  const order: number[] = [];
  await serial.map([1, 2, 3], async (item) => {
    order.push(item);
    await delay(1);
    return item;
  });
  assert.deepEqual(order, [1, 2, 3]);

  await expect(
    new ParallelMap(2).map([1, 2], async (item) => {
      if (item === 2) throw new Error('handler failed');
      return item;
    }),
  ).rejects.toThrow(/handler failed/);
});

const contentStreamPdf = (stream: string): Buffer =>
  Buffer.from(
    `%PDF-1.4\n1 0 obj\n<< /Length ${String(stream.length)} >>\nstream\n${stream}\nendstream\nendobj\n%%EOF\n`,
    'latin1',
  );

const flatePdf = (stream: string): Buffer => {
  const compressed = deflateSync(Buffer.from(stream, 'latin1'));
  const head = Buffer.from(
    `%PDF-1.4\n1 0 obj\n<< /Length ${String(compressed.length)} /Filter /FlateDecode >>\nstream\n`,
    'latin1',
  );
  const tail = Buffer.from('\nendstream\nendobj\n%%EOF\n', 'latin1');
  return Buffer.concat([head, compressed, tail]);
};

test('PdfTextExtractor.extract：Tj / TJ / 转义 / FlateDecode / 损坏流跳过', () => {
  const windows = contentStreamPdf('BT [(ignored)] XX (kept) Tj ET').toString('latin1').replaceAll('\n', '\r\n');
  assert.equal(PdfTextExtractor.extract(Buffer.from(windows, 'latin1')), 'kept');
  for (const raw of ['streaming\n(bad) Tj\nendstream', 'stream\nendstream', 'stream\n\nendstream']) {
    assert.equal(PdfTextExtractor.extract(Buffer.from(raw)), '');
  }
  assert.equal(PdfTextExtractor.extract(contentStreamPdf('(ok) Tj (incomplete\\')), 'ok');
  assert.equal(
    PdfTextExtractor.extract(contentStreamPdf('BT /F1 12 Tf (Hello) Tj (World) Tj ET')),
    'Hello World',
  );
  assert.equal(PdfTextExtractor.extract(contentStreamPdf('BT [(A) -20 (B)] TJ ET')), 'A B');
  assert.equal(
    PdfTextExtractor.extract(contentStreamPdf('(line\\nnext) Tj')),
    'line next',
    '转义换行在最终空白折叠后成为单个空格',
  );
  assert.equal(PdfTextExtractor.extract(contentStreamPdf('(\\101\\102C) Tj')), 'ABC');
  assert.equal(PdfTextExtractor.extract(flatePdf('(compressed text) Tj')), 'compressed text');

  const brokenFlate = Buffer.concat([
    Buffer.from(
      '%PDF-1.4\n1 0 obj\n<< /Filter /FlateDecode >>\nstream\n',
      'latin1',
    ),
    Buffer.from('not really deflate data', 'latin1'),
    Buffer.from('\nendstream\nendobj\n', 'latin1'),
  ]);
  assert.equal(PdfTextExtractor.extract(brokenFlate), '', '损坏压缩流必须跳过而不是抛出');
  assert.equal(PdfTextExtractor.extract(Buffer.from('%PDF-1.4 no streams', 'latin1')), '');
});

test('PdfTextExtractor.extract：超过总字符上限时显式标记截断', () => {
  const huge = `(${'A'.repeat(PdfTextExtractor.MAX_OUTPUT_CHARS + 100)}) Tj`;
  const text = PdfTextExtractor.extract(contentStreamPdf(huge));
  assert.ok(text.endsWith('…[PDF 文本超过提取上限，已截断；完整内容请查看原文件]'));
  assert.ok(text.length > PdfTextExtractor.MAX_OUTPUT_CHARS);
});

test('PdfTextExtractor.extractAsync：可选增强缺失/失败时回退零依赖实现', async () => {
  const pdf = contentStreamPdf('(fallback text) Tj');
  assert.equal(await PdfTextExtractor.extractAsync(pdf), PdfTextExtractor.extract(pdf));
});
