/**
 * 覆盖补测：`src/kernel/util/toolTexts.ts` 的两条**形状守卫**分支。
 *
 * 真实 `defaults/*.json` 永远是合法表，所以「目录形状不符 ⇒ fail-closed 抛错」这两条
 * 只能在注入替身时触发：本文件把 `builtinDefaults.json` 换成可编程桩（不读盘、不改仓库文件），
 * 逐条钉住描述表与参数表各自的形状校验，以及合法表的正常读取路径。
 */
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';

const holder = vi.hoisted(() => ({
  shape: 'bad' as 'bad' | 'badParams' | 'good',
}));

vi.mock('../../../../src/kernel/util/builtinDefaults.ts', () => ({
  builtinDefaults: {
    json: (name: string): unknown => {
      if (holder.shape === 'good') {
        return name === 'tool-texts' ? { read_file: '读取文件' } : { 'read_file.path': '路径' };
      }
      if (holder.shape === 'badParams') {
        return name === 'tool-texts' ? { read_file: '读取文件' } : ['不是记录'];
      }
      return ['不是记录'];
    },
  },
}));

import { ToolTexts } from '../../../../src/kernel/util/toolTexts.ts';

test('toolTexts：描述表形状不符 ⇒ fail-closed 抛错（不静默返回空描述）', () => {
  holder.shape = 'bad';
  assert.throws(() => ToolTexts.description('read_file'), /toolTexts|形状|shape/u);
});

test('toolTexts：参数表形状不符 ⇒ fail-closed 抛错', () => {
  holder.shape = 'badParams';
  assert.throws(() => ToolTexts.parameter('read_file', 'path'), /toolTexts|形状|shape/u);
});

test('toolTexts：合法表 ⇒ 描述与参数占位符替换都可用；缺键仍抛错', () => {
  holder.shape = 'good';
  assert.equal(ToolTexts.description('read_file'), '读取文件');
  assert.equal(ToolTexts.parameter('read_file', 'path'), '路径');
  assert.throws(() => ToolTexts.description('missing_tool'), /missing_tool/u);
  assert.throws(() => ToolTexts.parameter('read_file', 'missing_param'), /read_file\.missing_param/u);
});
