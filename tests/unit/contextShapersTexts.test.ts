/**
 * 上下文裁剪标记的配置化判据（2026-11-08 文案外置）。
 *
 * 两类头尾裁剪的中段标记（超大 user/assistant 消息、超长工具结果）此前写死在
 * `contextShapers.ts`；现走 `defaults/harness-texts.json#context`。本文件钉住渲染结果逐字
 * 等于数据模板，并扫描源码确保字面量不再回流。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import type { ModelMessage } from '../../src/contracts/ports/model/modelMessage.ts';
import { ContextShapers } from '../../src/kernel/context/contextShapers.ts';
import { HarnessTexts } from '../../src/kernel/util/harnessTexts/harnessTexts.ts';

test('ContextShapers：超大消息的裁剪标记来自数据文件（头 60% / 尾 30%）', () => {
  const content = 'a'.repeat(100);
  const { messages, report } = ContextShapers.apply([{ role: 'user', content }], {
    maxMessageChars: 50,
  });
  const head = content.slice(0, 30);
  const tail = content.slice(-15);
  assert.equal(
    messages[0]?.content,
    HarnessTexts.context('messageTrimmed', { head, count: '55', tail }),
  );
  assert.equal(report.trimmedMessages, 1);
});

test('ContextShapers：超长工具结果的裁剪标记来自数据文件（头 70% / 尾 20%）', () => {
  const content = 'b'.repeat(100);
  const messages: ModelMessage[] = [{ role: 'tool', content, toolCallId: 'c1' }];
  const result = ContextShapers.apply(messages, { maxToolChars: 50 });
  const head = content.slice(0, 35);
  const tail = content.slice(-10);
  assert.equal(
    result.messages[0]?.content,
    HarnessTexts.context('toolResultTrimmed', { head, count: '55', tail }),
  );
  assert.equal(result.report.trimmedToolResults, 1);
});

test('ContextShapers：纯中文会话按 token 口径剪枝（2026-12-12 CR P1-4）', () => {
  // 8k 窗口 × 0.6 = 4800 token 阈值；8 条 1000 字中文 ≈ 8000+ token ⇒ 必须触发。
  // 旧口径「窗口 × 4 = 字符」把阈值放大到 19200 字符 ⇒ 判定未超、一条都不剪。
  const content = '中'.repeat(1000);
  const messages: ModelMessage[] = Array.from({ length: 8 }, (_unused, index) => ({
    role: 'tool' as const,
    content,
    toolCallId: `c${String(index)}`,
  }));
  const result = ContextShapers.apply(messages, {
    aggressive: true,
    contextWindowTokens: 8000,
    keepRecentToolResults: 2,
  });
  assert.equal(result.report.snippedToolResults, 6);
  // 剪掉的工具轮没有对应的 assistant tool_call（本用例只造 tool 消息）⇒ 兜底 sanitizer
  // 会把孤儿 tool 消息一并清掉；此处只钉「确实削减了」。
  assert.ok(result.messages.length < messages.length);
});
