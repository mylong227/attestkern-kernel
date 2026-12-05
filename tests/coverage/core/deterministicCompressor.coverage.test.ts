/**
 * 覆盖率补测（域 D / context）：`DeterministicCompressor`。
 *
 * 覆盖目标：
 *  - 实例方法（缓存命中 / LRU 条数与字符预算淘汰 / 超长键不缓存）；
 *  - 无损 JSON 紧凑化的护栏（数值字面量逐一对齐、重复键、越界整数）；
 *  - 截断预算收敛（head/tail/maxLines 三者的交叉钳制）；
 *  - 去重、历史折叠与 `compress` 的五个阶段开关；
 *  - 静态门面等价性。
 *
 * 已知不可达（见文末说明）：`remember` 的 `cache.has(key)` 为真分支——调用点只在
 * `cached` 未命中时进入，键此时必不在表内。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import {
  DeterministicCompressor,
  type ContextSegment,
} from '../../../src/kernel/context/deterministicCompressor.ts';

/** 造一条上下文分片。 */
const segmentOf = (
  key: string,
  kind: ContextSegment['kind'],
  text: string,
): ContextSegment => ({ key, kind, text });

test('byteLength：UTF-8 字节口径 + 命中缓存 + 条数/字符预算淘汰', () => {
  const compressor = new DeterministicCompressor();
  assert.equal(compressor.byteLength(''), 0);
  assert.equal(compressor.byteLength('abc'), 3);
  // 命中缓存（第二次走 cached 分支，不重新 encode）。
  assert.equal(compressor.byteLength('abc'), 3);
  assert.equal(compressor.byteLength('汉'), 3);

  // 条数上限（1024）：插入 1100 个不同键必然触发 LRU 淘汰。
  for (let index = 0; index < 1100; index += 1) {
    assert.equal(compressor.byteLength(`key-${String(index)}`), `key-${String(index)}`.length);
  }
  // 淘汰后最早键重新计算，结果仍正确。
  assert.equal(compressor.byteLength('key-0'), 'key-0'.length);

  // 单键超过 CACHE_MAX_TEXT（256 KiB）⇒ 不缓存（remember 早返回）。
  const huge = 'x'.repeat(262_145);
  assert.equal(compressor.byteLength(huge), 262_145);

  // 总字符预算（1 Mi）：6 × 200 KB 越预算 ⇒ 从最旧开始淘汰。
  for (let index = 0; index < 6; index += 1) {
    const text = `${String(index)}${'y'.repeat(200_000)}`;
    assert.equal(compressor.byteLength(text), text.length);
  }

  // 静态门面与实例同口径。
  assert.equal(DeterministicCompressor.byteLength('abc'), 3);
});

test('collapseBlankLines：去行尾空白并把 3+ 空行压成 1 个空行', () => {
  assert.equal(
    DeterministicCompressor.collapseBlankLines('a  \n\n\n\nb\t\nc'),
    'a\n\nb\nc',
  );
  assert.equal(new DeterministicCompressor().collapseBlankLines('x\r\ny'), 'x\r\ny');
});

test('minifyJsonBlock：无损才紧凑化，字面量有变一律原样返回', () => {
  // 合法 JSON 且数值字面量一致 ⇒ 紧凑化。
  assert.equal(
    DeterministicCompressor.minifyJsonBlock(' {"a": 1, "b": [2, 3], "s": "x  y"} '),
    '{"a":1,"b":[2,3],"s":"x  y"}',
  );
  // 数组形态同样处理。
  assert.equal(DeterministicCompressor.minifyJsonBlock('[ 1, 2 ]'), '[1,2]');
  // 非 JSON / JSON 语法错误 / 非对象包裹 ⇒ 原样。
  assert.equal(DeterministicCompressor.minifyJsonBlock('not json'), 'not json');
  assert.equal(DeterministicCompressor.minifyJsonBlock('{oops}'), '{oops}');
  assert.equal(DeterministicCompressor.minifyJsonBlock('"scalar"'), '"scalar"');
  // 1.0 → 1 会被 `sameNumberLiterals` 拦下。
  assert.equal(DeterministicCompressor.minifyJsonBlock('{"n": 1.0}'), '{"n": 1.0}');
  // 超出安全整数的 id 被 double 舍入 ⇒ 拦下。
  assert.equal(
    DeterministicCompressor.minifyJsonBlock('{"id": 9007199254740993}'),
    '{"id": 9007199254740993}',
  );
  // 重复键丢值 ⇒ 字面量集合变化 ⇒ 拦下。
  assert.equal(DeterministicCompressor.minifyJsonBlock('{"a": 1, "a": 2}'), '{"a": 1, "a": 2}');
});

test('shrinkLossless：空串短路、缓存命中、非 JSON 逐字节原样', () => {
  const compressor = new DeterministicCompressor();
  assert.equal(compressor.shrinkLossless(''), '');
  const json = '{"a": 1}';
  assert.equal(compressor.shrinkLossless(json), '{"a":1}');
  // 第二次命中缓存。
  assert.equal(compressor.shrinkLossless(json), '{"a":1}');
  // 行尾空白/空行不是「确定冗余」（补丁语义）⇒ 不改写。
  const patch = ' context  \n\n\n next';
  assert.equal(compressor.shrinkLossless(patch), patch);
  assert.equal(DeterministicCompressor.shrinkLossless('plain'), 'plain');
});

test('truncateLongOutput：头尾保留、省略标记、预算收敛到 maxLines 内', () => {
  const lines = Array.from({ length: 10 }, (_, index) => `L${String(index)}`).join('\n');
  // 未超限 ⇒ 原样。
  assert.equal(DeterministicCompressor.truncateLongOutput(lines, 10, 3, 3), lines);
  // 头 2 + 标记 1 + 尾 2 = 5 行。
  const truncated = DeterministicCompressor.truncateLongOutput(lines, 5, 2, 2);
  assert.equal(truncated.split('\n').length, 5);
  assert.match(truncated, /… \[6 lines omitted of 10\]/u);
  assert.ok(truncated.startsWith('L0\nL1\n'));
  assert.ok(truncated.endsWith('L8\nL9'));

  // maxLines=0 ⇒ 预算 0：只有省略标记。
  const onlyMarker = DeterministicCompressor.truncateLongOutput(lines, 0, 5, 5);
  assert.equal(onlyMarker, '… [10 lines omitted of 10]');

  // tailLines=0 ⇒ 无尾部。
  const headOnly = DeterministicCompressor.truncateLongOutput(lines, 5, 2, 0);
  assert.deepEqual(headOnly.split('\n'), ['L0', 'L1', '… [8 lines omitted of 10]']);

  // headLines=0 ⇒ 无头部。
  const tailOnly = DeterministicCompressor.truncateLongOutput(lines, 5, 0, 2);
  assert.deepEqual(tailOnly.split('\n'), ['… [8 lines omitted of 10]', 'L8', 'L9']);

  // headLines 超过预算 ⇒ 收敛到 budget（不让结果行数越界）。
  assert.equal(
    DeterministicCompressor.truncateLongOutput(lines, 4, 99, 99).split('\n').length,
    4,
  );
});

test('deduplicateSegments：kind+text 完全相同的只留首次，保序', () => {
  const segments = [
    segmentOf('k1', 'user', 'same'),
    segmentOf('k2', 'user', 'same'),
    segmentOf('k3', 'system', 'same'),
    segmentOf('k4', 'user', 'other'),
  ];
  const out = DeterministicCompressor.deduplicateSegments(segments);
  assert.deepEqual(
    out.map((entry) => entry.key),
    ['k1', 'k3', 'k4'],
  );
});

test('foldHistorySegments：对话轮次超限后折叠，非对话与已折叠项不动', () => {
  const segments = [
    segmentOf('s1', 'system', 'sys'),
    segmentOf('u1', 'user', ' first   user '),
    segmentOf('a1', 'assistant', 'assistant'),
    segmentOf('u2', 'user', `second ${'长'.repeat(120)}`),
    segmentOf('h1', 'history', '[folded #9] old'),
    segmentOf('u3', 'user', 'third'),
  ];
  const folded = DeterministicCompressor.foldHistorySegments(segments, 1);
  // 第 1 条对话轮次保留；其后每条对话（含 assistant）都折叠。
  assert.deepEqual(folded[1], segments[1]);
  const second = folded[2];
  assert.equal(second?.kind, 'history');
  assert.equal(second?.key, 'a1');
  const third = folded[3];
  assert.equal(third?.kind, 'history');
  assert.equal(third?.key, 'u2');
  assert.match(third?.text ?? '', /^\[folded #3\] second 长+…$/u);
  // 预览最多 80 字符（含「[folded #3] 」前缀与省略号）。
  assert.ok((third?.text ?? '').length <= 100);
  assert.deepEqual(folded[4], segments[4]);
  assert.equal(folded[5]?.kind, 'history');
  // 静态门面等价。
  assert.deepEqual(
    DeterministicCompressor.foldHistorySegments(segments, 1).map((entry) => entry.kind),
    folded.map((entry) => entry.kind),
  );
});

test('compress：默认阶段顺序、选项开关与空输入比率', () => {
  const compressor = new DeterministicCompressor();
  const empty = compressor.compress([]);
  assert.equal(empty.report.ratio, 1);
  assert.equal(empty.report.savedBytes, 0);

  const segments = [
    segmentOf('a', 'user', '{"x": 1, "y": 2}'),
    segmentOf('b', 'user', '{"x": 1, "y": 2}'),
    segmentOf('c', 'assistant', Array.from({ length: 8 }, (_, i) => `line ${String(i)}`).join('\n')),
    segmentOf('d', 'system', 'keep'),
  ];
  const defaults = compressor.compress(segments, { maxLines: 3, headLines: 1, tailLines: 1 });
  assert.deepEqual(
    defaults.report.stages.map((stage) => stage.stage),
    ['minify-json', 'dedupe', 'truncate-output', 'fold-history'],
  );
  assert.ok(defaults.report.originalBytes > 0);
  assert.ok(defaults.report.ratio <= 1);
  assert.equal(defaults.report.savedBytes, defaults.report.originalBytes - defaults.report.compressedBytes);
  // 去重后只剩一条 user JSON。
  assert.equal(defaults.segments.filter((entry) => entry.text === '{"x":1,"y":2}').length, 1);

  const minimal = compressor.compress(segments, {
    collapseBlank: true,
    minifyJson: false,
    dedupe: false,
    maxLines: 100,
    foldAfter: 100,
  });
  assert.deepEqual(
    minimal.report.stages.map((stage) => stage.stage),
    ['collapse-blank', 'truncate-output', 'fold-history'],
  );
});

test('静态 compressContext 门面与实例压缩一致', () => {
  const segments = [segmentOf('a', 'user', '{"k": 1}')];
  const viaStatic = DeterministicCompressor.compressContext(segments);
  const viaInstance = new DeterministicCompressor().compress(segments);
  assert.deepEqual(viaStatic.segments, viaInstance.segments);
  assert.deepEqual(viaStatic.report.stages, viaInstance.report.stages);
});
