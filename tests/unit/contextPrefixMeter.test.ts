/**
 * M88 tools 前缀复用率测量判据：provider 序列化 prompt 中 tools 位于 system 与全部消息
 * 之前——tools 抖动会让 provider 前缀从第 0 字节断裂，而消息复用率照样报高值
 * （旧口径最大失真源）。本判据钉住：tools 与消息**分开测量、分开输出**；
 * 前缀保留型变更（尾部追加）= 1；中段变更 < 1；未测量 = undefined（不是 0）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ContextPrefixMeter } from '../../src/kernel/core/session/contextPrefixMeter.ts';
import type { ModelMessage } from '../../src/contracts/ports/model/model.ts';
import type { ToolDefinition } from '../../src/contracts/ports/tool/tool/toolDefinition.ts';

/** 每次新对象（模拟投影层逐步重建消息列表）。 */
const messageOf = (content: string): ModelMessage[] => [{ role: 'user', content }];

const toolOf = (name: string): ToolDefinition => ({
  name,
  description: `工具 ${name}`,
  parameters: { type: 'object', properties: {} },
});

test('m88-tools-prefix-meter: 首次测量无基准——消息与 tools 复用率都是 undefined', () => {
  const meter = new ContextPrefixMeter();
  meter.measure(messageOf('你好'), [toolOf('read_file')]);
  assert.equal(meter.ratio, undefined);
  assert.equal(meter.toolsRatio, undefined, '首次 tools 测量无基准，必须缺省（不是 0）');
});

test('m88-tools-prefix-meter: 相邻同工具数组 ⇒ tools 复用率 1（消息独立测）', () => {
  const meter = new ContextPrefixMeter();
  meter.measure(messageOf('同一轮'), [toolOf('read_file'), toolOf('edit')]);
  meter.measure(messageOf('同一轮'), [toolOf('read_file'), toolOf('edit')]);
  assert.equal(meter.ratio, 1);
  assert.equal(meter.toolsRatio, 1);
});

test('m88-tools-prefix-meter: 尾部追加工具 ≈ 前缀保留（仅 JSON 收口字节分歧）', () => {
  const meter = new ContextPrefixMeter();
  meter.measure(messageOf('同一轮'), [toolOf('read_file')]);
  meter.measure(messageOf('同一轮'), [toolOf('read_file'), toolOf('tool_search')]);
  assert.ok(
    meter.toolsRatio !== undefined && meter.toolsRatio > 0.9,
    `尾部追加只在数组收口字节分歧，实测 ${String(meter.toolsRatio)}`,
  );
  assert.equal(meter.ratio, 1, '消息侧不受 tools 参数影响');
});

test('m88-tools-prefix-meter: 中段变更/类别切换 ⇒ tools 复用率 < 1（可归因信号）', () => {
  const meter = new ContextPrefixMeter();
  meter.measure(messageOf('同一轮'), [toolOf('read_file'), toolOf('edit'), toolOf('shell')]);
  meter.measure(messageOf('同一轮'), [toolOf('read_file'), toolOf('shell')]);
  assert.ok(
    meter.toolsRatio !== undefined && meter.toolsRatio < 1,
    `中段移除断裂前缀，实测 ${String(meter.toolsRatio)}`,
  );
});

test('m88-tools-prefix-meter: 未传 tools 的请求不更新 tools 基准', () => {
  const meter = new ContextPrefixMeter();
  meter.measure(messageOf('同一轮'), [toolOf('read_file')]);
  meter.measure(messageOf('同一轮'));
  assert.equal(meter.ratio, 1);
  assert.equal(meter.toolsRatio, undefined, '无 tools 请求不产出 tools 复用率');
  meter.measure(messageOf('同一轮'), [toolOf('read_file')]);
  assert.equal(meter.toolsRatio, 1, '恢复传 tools 后以最近一次 tools 基准复算');
});
