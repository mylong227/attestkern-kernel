/**
 * 上下文裁剪标记的配置化判据（2026-11-08 文案外置）。
 *
 * 两类头尾裁剪的中段标记（超大 user/assistant 消息、超长工具结果）此前写死在
 * `contextShapers.ts`；现走 `defaults/harness-texts.json#context`。本文件钉住渲染结果逐字
 * 等于数据模板，并扫描源码确保字面量不再回流。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';

import type { ModelMessage } from '../../src/contracts/ports/model/modelMessage.ts';
import { ContextShapers } from '../../src/kernel/context/contextShapers.ts';
import { HarnessTexts } from '../../src/kernel/util/harnessTexts.ts';
import { GateScriptLoader } from './gateScriptLoader.ts';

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

test('反硬编码：contextShapers 的裁剪标记只在 defaults/harness-texts.json#context 里', async () => {
  const repo = fileURLToPath(new URL('../..', import.meta.url));
  const source = readFileSync(`${repo}/src/kernel/context/contextShapers.ts`, 'utf8');
  const gate = await GateScriptLoader.load<{ StyleCheck: { stripComments(text: string): string } }>(
    repo,
    'scripts/styleCheck.mjs',
  );
  const code = gate.StyleCheck.stripComments(source);
  for (const literal of ['单条消息过长', '工具结果中段已裁剪', '如需全文请重新读取源文件']) {
    assert.equal(code.includes(literal), false, `contextShapers.ts 不得再硬编码文案：${literal}`);
  }
});
