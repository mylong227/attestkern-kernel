/**
 * 覆盖补收口（批次 400b）：`context/contextPrefixMeter.ts` 残余分支。
 *
 * 基线（rows11）：1 语句 / 6 分支。补的是：同一消息对象命中 WeakMap 序列化缓存、
 * 空消息列表（单片段长度分支）、中段改写（commonPrefix 截断）、消息条数增减、
 * 尾部追加型复用；空串 tools 的 JSON 长度恒 ≥2，不可达的 0 长度兜底已删除。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { ModelMessage } from '../../../../src/contracts/ports/model/model.ts';
import type { ToolDefinition } from '../../../../src/contracts/ports/tool/tool/toolDefinition.ts';
import { ContextPrefixMeter } from '../../../../src/kernel/core/session/contextPrefixMeter.ts';

const userMessage = (content: string): ModelMessage => ({ role: 'user', content });

const toolOf = (name: string): ToolDefinition => ({
  name,
  description: name,
  parameters: { type: 'object', properties: {} },
});

test('serialize：同一消息对象第二次测量命中 WeakMap 缓存', () => {
  const meter = new ContextPrefixMeter();
  const message = userMessage('同一条');
  meter.measure([message], [toolOf('read_file')]);
  meter.measure([message], [toolOf('read_file')]);
  assert.equal(meter.ratio, 1);
});

test('measure：空消息列表两次 —— 长度只含方括号（单片段分支）', () => {
  const meter = new ContextPrefixMeter();
  meter.measure([]);
  meter.measure([]);
  assert.equal(meter.ratio, 1);
});

test('measure：无 tools 与空 tools 数组都不产出 tools 复用率', () => {
  const meter = new ContextPrefixMeter();
  meter.measure([userMessage('a')]);
  meter.measure([userMessage('a')], []);
  assert.equal(meter.toolsRatio, undefined, '首次带空 tools 仍无基准');
  meter.measure([userMessage('a')], []);
  assert.equal(meter.toolsRatio, 1, '空数组序列化串相同 ⇒ 复用率 1');
});

test('measure：中段消息改写 ⇒ 复用率 < 1（走 commonPrefix 截断）', () => {
  const meter = new ContextPrefixMeter();
  meter.measure([userMessage('甲'), userMessage('乙'), userMessage('丙')]);
  meter.measure([userMessage('甲'), userMessage('乙改'), userMessage('丙')]);
  assert.ok(meter.ratio !== undefined && meter.ratio < 1);
});

test('measure：消息条数增减 ⇒ 在末个共有片段处按长度差截断', () => {
  const meter = new ContextPrefixMeter();
  meter.measure([userMessage('一'), userMessage('二')]);
  meter.measure([userMessage('一')]);
  assert.ok(meter.ratio !== undefined && meter.ratio < 1, '少了尾条 ⇒ 相对上一条请求前缀不完整');
  meter.measure([userMessage('一'), userMessage('二'), userMessage('三')]);
  assert.ok(meter.ratio !== undefined && meter.ratio < 1, '多了尾条 ⇒ 旧请求的收口字节不同');
});
