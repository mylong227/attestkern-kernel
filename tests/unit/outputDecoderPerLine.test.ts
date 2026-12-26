/**
 * `OutputDecoder` 逐行判定（2026-12-12 CR R4/p19-6）：
 *  - 单个 U+FFFD（含截断在多字节中间）不得让整段输出按 GBK 重解；
 *  - 真正的 GBK 行仍被解成正确中文；
 *  - 源文本本来就含 U+FFFD 时保留 UTF-8（GBK 解不出更好证据）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { OutputDecoder } from '../../src/kernel/adapters/tool/shell/outputDecoder.ts';

test('单行含截断多字节：其余行中文保持原样，只有该行受影响', () => {
  const decoder = new OutputDecoder();
  const lines = Buffer.concat([
    Buffer.from('中文第一行\n', 'utf8'),
    // 合法 UTF-8 中文后跟一个被截断的 4 字节序列首字节。
    Buffer.from('中文第二行', 'utf8'),
    Buffer.from([0xf0]),
    Buffer.from('\n第三行\n', 'utf8'),
  ]);
  const decoded = decoder.decode(lines);
  assert.ok(decoded.startsWith('中文第一行\n'), decoded);
  assert.ok(decoded.endsWith('\n第三行\n'), decoded);
  assert.ok(decoded.includes('中文第二行'), decoded);
});

test('GBK 行按行回退解码，同段的 UTF-8 中文不受影响', () => {
  const decoder = new OutputDecoder();
  // 「中文」的 GBK 编码：D6 D0 CE C4。
  const gbkLine = Buffer.from([0xd6, 0xd0, 0xce, 0xc4]);
  const buffer = Buffer.concat([Buffer.from('utf8-中文\n', 'utf8'), gbkLine]);
  const decoded = decoder.decode(buffer);
  assert.equal(decoded, 'utf8-中文\n中文');
});

test('源文本里的 U+FFFD（EF BF BD）保留 UTF-8，不被误判成 GBK', () => {
  const decoder = new OutputDecoder();
  const text = 'replacement: \uFFFD\n';
  const decoded = decoder.decode(Buffer.from(text, 'utf8'));
  assert.equal(decoded, text);
});

test('换行边界保留：首尾空行不丢失', () => {
  const decoder = new OutputDecoder();
  assert.equal(decoder.decode(Buffer.from('\n\na\n', 'utf8')), '\n\na\n');
  assert.equal(decoder.decode(Buffer.alloc(0)), '');
});
