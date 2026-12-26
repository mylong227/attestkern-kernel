/**
 * 覆盖率缺口收口（2026-12-12 CR5，第二批）：
 * 三处纯函数/纯文件系统入口的边界分支——HTML 线性扫描、模型响应形状守卫、
 * 候选补丁崩溃恢复日志。都是「只有畸形/异常输入才走到」的分支，用合成输入直接覆盖。
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, vi } from 'vitest';
import { AtomicFileWriter } from '../../src/kernel/util/concurrency/atomicFileWriter.ts';

import { HtmlToText } from '../../src/kernel/adapters/tool/web/htmlToText.ts';
import { ModelResponseShape } from '../../src/kernel/adapters/model/modelResponseShape.ts';
import { ModelCallError } from '../../src/contracts/errors/modelCallError.ts';
import { PatchedFileJournal } from '../../src/kernel/adapters/tool/fs/patchCandidatesTool/patchedFileJournal.ts';

test('HtmlToText：标题/列表/表格/链接/注释/残缺标签/实体各分支', () => {
  assert.match(HtmlToText.convert('<h2>T</h2><p>x</p>'), /## T/);
  assert.equal(HtmlToText.convert('<!-- 没有收尾'), '');
  assert.equal(HtmlToText.convert('a <b'), 'a <b', '没有 > 的尾巴原样保留');
  assert.equal(HtmlToText.convert('<!doctype html><p>x</p>'), 'x');
  assert.equal(HtmlToText.convert('<>x'), 'x');
  assert.equal(HtmlToText.convert('<script>if (a < b) {'), '', '丢弃块无结束标签 ⇒ 到文末');
  assert.match(HtmlToText.convert('<table><tr><td>a</td><td>b</td></tr></table>'), /a \| b/u);
  assert.equal(HtmlToText.convert('<br>'), '');
  assert.equal(HtmlToText.convert('<hr>'), '');
  assert.match(HtmlToText.convert('<li>a</li><li>b</li>'), /- a\n\n?- b/u);
  assert.equal(HtmlToText.convert('<a href="javascript:void(0)">x</a>'), 'x', '非 http 链接不附 URL');
  assert.equal(HtmlToText.convert('<a>x</a>'), 'x', '无 href 不附 URL');
  assert.equal(HtmlToText.convert('<a href=http://e.com>t</a>'), 't (http://e.com)', '裸值 href');
  assert.equal(HtmlToText.convert('a\n\n\n\nb'), 'a\n\nb', '连续空行收敛');
  assert.equal(HtmlToText.convert('<p>a</p><p>b</p>'), 'a\nb');
  assert.equal(HtmlToText.convert('&#x1f600; &amp;'), '😀 &');
  assert.equal(HtmlToText.convert('&#x110000;'), '', '越界码点转空串');
});

test('ModelResponseShape：tool_calls 元素/函数形状守卫', () => {
  const provider = 'openai';
  const text = '{"tool_calls":1}';
  assert.deepEqual(ModelResponseShape.toolCallEntriesOf(undefined, provider, text), []);
  assert.deepEqual(ModelResponseShape.toolCallEntriesOf(null, provider, text), []);
  assert.throws(() => ModelResponseShape.toolCallEntriesOf({}, provider, text), ModelCallError);
  assert.throws(() => ModelResponseShape.toolCallEntriesOf([null], provider, text), ModelCallError);
  assert.equal(
    ModelResponseShape.toolCallEntriesOf([{ function: { name: 'x' } }], provider, text).length,
    1,
  );
  assert.throws(() => ModelResponseShape.functionOf({}, provider, text), ModelCallError);
  assert.throws(
    () => ModelResponseShape.functionOf({ function: { name: 1 } }, provider, text),
    ModelCallError,
  );
  assert.deepEqual(ModelResponseShape.functionOf({ function: { name: 'n', arguments: '{}' } }, provider, text), {
    name: 'n',
    args: '{}',
  });
});

test('ModelResponseShape：有界摘要与错误体有界读取', async () => {
  assert.equal(ModelResponseShape.boundedSummary('x'.repeat(5000)).length, 2000);
  assert.equal(ModelResponseShape.boundedSummary(null), 'null');
  const summary = ModelResponseShape.boundedSummary({
    a: [],
    b: [{ k: 1 }],
    c: null,
    d: { z: 1 },
    e: 'y'.repeat(500),
  });
  assert.match(summary, /a\[0\]/u);
  assert.match(summary, /b\[1\]/u);
  assert.ok(summary.length <= 2000);

  const nullBody = new Response(null);
  assert.equal(await ModelResponseShape.drainBounded(nullBody), '<unreadable>');
  const noReader = { body: {}, text: async () => 'x' } as unknown as Response;
  assert.equal(await ModelResponseShape.drainBounded(noReader), '<unreadable>');
  const big = new Response('z'.repeat(5000));
  assert.ok((await ModelResponseShape.drainBounded(big)).length > 0);
  const throwing = new Response(
    new ReadableStream({
      pull: () => {
        throw new Error('read boom');
      },
    }),
  );
  assert.equal(await ModelResponseShape.drainBounded(throwing), '<unreadable>');
});

test('PatchedFileJournal：record/recover 的还原、跳过、删除、越界与坏日志分支', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-journal-gap-'));
  try {
    const writer = new AtomicFileWriter();
    const journal = new PatchedFileJournal(root, writer);
    const retryTarget = join(root, 'retry.txt');
    writeFileSync(retryTarget, 'patched');
    const pending = await journal.record([
      { target: 'retry.txt', original: 'original', patched: 'patched' },
      { target: 'missing.txt', original: 'untouched', patched: 'patched' },
    ]);
    assert.ok(pending);
    const write = vi.spyOn(writer, 'write').mockRejectedValueOnce(new Error('busy'));
    try {
      assert.deepEqual(await journal.recover(), []);
      assert.ok(existsSync(join(root, pending)));
      assert.equal(readFileSync(retryTarget, 'utf8'), 'patched');
    } finally {
      write.mockRestore();
    }
    assert.deepEqual(await journal.recover(), ['retry.txt']);
    assert.equal(readFileSync(retryTarget, 'utf8'), 'original');
    assert.equal(existsSync(join(root, pending)), false);
    assert.equal(existsSync(join(root, 'missing.txt')), false);
    assert.equal(await journal.record([]), undefined, '空条目不落日志');

    // 1) 内容 == 候选写入 ⇒ 还原原文并删日志。
    writeFileSync(join(root, 'a.txt'), 'patched', 'utf8');
    const relA = await journal.record([{ target: 'a.txt', original: 'orig', patched: 'patched' }]);
    assert.ok(relA !== undefined);
    assert.deepEqual(await journal.recover(), ['a.txt']);
    assert.equal(readFileSync(join(root, 'a.txt'), 'utf8'), 'orig');
    assert.equal(existsSync(join(root, relA)), false);

    // 2) 内容被别人改过 ⇒ 跳过，日志核对完即删。
    writeFileSync(join(root, 'b.txt'), 'other', 'utf8');
    const relB = await journal.record([{ target: 'b.txt', original: 'orig', patched: 'patched' }]);
    assert.deepEqual(await journal.recover(), []);
    assert.equal(readFileSync(join(root, 'b.txt'), 'utf8'), 'other');
    assert.equal(existsSync(join(root, relB ?? '')), false);

    // 3) original === null（原本不存在）⇒ 删除候选文件。
    writeFileSync(join(root, 'c.txt'), 'patched', 'utf8');
    await journal.record([{ target: 'c.txt', original: null, patched: 'patched' }]);
    assert.deepEqual(await journal.recover(), ['c.txt']);
    assert.equal(existsSync(join(root, 'c.txt')), false);

    // 4) 越界目标 ⇒ 跳过（不碰区外文件）。
    const outside = join(root, '..', `outside-${String(Date.now())}.txt`);
    writeFileSync(outside, 'patched', 'utf8');
    await journal.record([{ target: `../${outside.split(/[\\/]/u).pop() ?? ''}`, original: 'x', patched: 'patched' }]);
    assert.deepEqual(await journal.recover(), []);
    assert.equal(readFileSync(outside, 'utf8'), 'patched');

    // 5) 坏 JSON / 形状非法 ⇒ 不抛、保留文件。
    mkdirSync(join(root, PatchedFileJournal.DIR), { recursive: true });
    writeFileSync(join(root, PatchedFileJournal.DIR, 'bad.json'), 'not json', 'utf8');
    for (const [index, invalid] of [null, {}, { entries: [null] }].entries()) {
      writeFileSync(join(root, PatchedFileJournal.DIR, `invalid-${index}.json`), JSON.stringify(invalid));
    }
    writeFileSync(
      join(root, PatchedFileJournal.DIR, 'shape.json'),
      JSON.stringify({ entries: [{ target: 1 }] }),
      'utf8',
    );
    assert.deepEqual(await journal.recover(), []);
    assert.equal(existsSync(join(root, PatchedFileJournal.DIR, 'bad.json')), true);

    // 6) 带 BOM 的候选内容还原后仍保留 BOM。
    writeFileSync(join(root, 'bom.txt'), '\uFEFFpatched', 'utf8');
    await journal.record([{ target: 'bom.txt', original: 'orig', patched: 'patched' }]);
    assert.deepEqual(await journal.recover(), ['bom.txt']);
    assert.equal(readFileSync(join(root, 'bom.txt'), 'utf8'), '\uFEFForig');

    await journal.clear(undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('ModelResponseShape.requireArrayField：缺失/非数组/空数组/非对象元素都结构化失败', () => {
  const provider = 'openai';
  const text = '{}';
  assert.throws(() => ModelResponseShape.requireArrayField(null, 'choices', provider, text), ModelCallError);
  assert.throws(() => ModelResponseShape.requireArrayField({}, 'choices', provider, text), ModelCallError);
  assert.throws(
    () => ModelResponseShape.requireArrayField({ choices: {} }, 'choices', provider, text),
    ModelCallError,
  );
  assert.throws(
    () => ModelResponseShape.requireArrayField({ choices: [] }, 'choices', provider, text),
    ModelCallError,
  );
  assert.throws(
    () => ModelResponseShape.requireArrayField({ choices: [null] }, 'choices', provider, text),
    ModelCallError,
  );
  assert.equal(
    ModelResponseShape.requireArrayField({ choices: [{ k: 1 }] }, 'choices', provider, text).length,
    1,
  );
});

test('ModelResponseShape.boundedSummary：数组首项的标量/对象/数组元素分支', () => {
  assert.match(ModelResponseShape.boundedSummary({ a: [1] }), /a\[0\]=1/u);
  assert.match(ModelResponseShape.boundedSummary({ a: [{ k: 'x' }] }), /k=x/u);
  assert.match(ModelResponseShape.boundedSummary({ a: [{ k: { n: 1 } }] }), /k/u);
  assert.match(ModelResponseShape.boundedSummary({ a: [null] }), /a\[0\]=null/u);
  assert.match(ModelResponseShape.boundedSummary({ a: [[1, 2]] }), /a\[0\]/u);
  assert.ok(ModelResponseShape.boundedSummary({ a: [{ k: 'x'.repeat(2000) }] }).length <= 2000);
});

test('HtmlToText：丢弃块的残缺结束标签与错配结束标签', () => {
  assert.equal(HtmlToText.convert('<script>x</'), '');
  assert.equal(HtmlToText.convert('<script>x</style></script>y'), 'y');
  assert.equal(HtmlToText.convert('<style>a</style>'), '');
});
