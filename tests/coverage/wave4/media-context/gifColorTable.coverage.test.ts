/**
 * 覆盖补测：`src/kernel/media/gifColorTable.ts`（调色板查表 + 越界安全）。
 *
 * 覆盖点：声明尺寸大于实际字节时按实际条目截断、正常索引写 RGBA、越界索引写黑色（不透明）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { GifColorTable } from '../../../../src/kernel/media/gifColorTable.ts';

test('构造：声明尺寸大于实际字节 ⇒ size 按可用条目截断', () => {
  const table = new GifColorTable(Uint8Array.from([1, 2, 3, 4, 5, 6]), 8);
  assert.equal(table.size, 2);
});

test('writeRgba：表内索引写对应 RGB，alpha 恒为 255', () => {
  const table = new GifColorTable(Uint8Array.from([10, 20, 30, 40, 50, 60]), 2);
  const target = new Uint8Array(8);
  table.writeRgba(target, 0, 1);
  assert.deepEqual([...target.slice(0, 4)], [40, 50, 60, 255]);
  table.writeRgba(target, 4, 0);
  assert.deepEqual([...target.slice(4, 8)], [10, 20, 30, 255]);
});

test('writeRgba：越界索引（含等于 size）写黑色，不读越界内存', () => {
  const table = new GifColorTable(Uint8Array.from([1, 2, 3]), 1);
  const target = new Uint8Array(8);
  table.writeRgba(target, 0, 5);
  table.writeRgba(target, 4, 1);
  assert.deepEqual([...target], [0, 0, 0, 255, 0, 0, 0, 255]);
});
