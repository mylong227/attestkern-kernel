/**
 * 图片附件预算判据（2026-11-08 审计 P2）：
 *  - 只降级 image/* 媒体类型；非图片附件永不省略；
 *  - PDF 不占图片字节预算，不会因「后来有截图」被删；
 *  - 图片省略文案提示 view_image，且同消息里的非图片附件仍保留。
 */
import assert from 'node:assert/strict';
import { describe, test } from 'vitest';

import { ContextImageBudget } from '../../src/kernel/context/contextImageBudget.ts';
import type { FileAttachment } from '../../src/contracts/ports/model/fileAttachment.ts';
import type { ModelMessage } from '../../src/contracts/ports/model/modelMessage.ts';

const fileOf = (name: string, mediaType: string, data: string): FileAttachment => ({
  name,
  mediaType,
  data,
});

const userMessage = (content: string, files: readonly FileAttachment[]): ModelMessage => ({
  role: 'user',
  content,
  files,
});

describe('ContextImageBudget：按媒体类型降级（2026-11-08 审计 P2）', () => {
  test('较早的 PDF + 较新的截图：PDF 完整保留，截图也保留', () => {
    const pdf = fileOf('spec.pdf', 'application/pdf', 'p'.repeat(800_000));
    const screenshot = fileOf('shot.png', 'image/png', 's'.repeat(100_000));
    const messages = [
      userMessage('这是 PDF', [pdf]),
      { role: 'assistant', content: '收到' },
      userMessage('这是截图', [screenshot]),
    ] satisfies ModelMessage[];
    ContextImageBudget.retainRecent(messages);
    const first = messages[0];
    assert.ok(first !== undefined);
    assert.equal(first.files?.length, 1, '非图片附件不得被省略');
    assert.equal(first.files?.[0]?.name, 'spec.pdf');
    assert.equal(first.content, '这是 PDF', '不得追加「图片已省略」文案');
    assert.equal(messages[2]?.files?.[0]?.name, 'shot.png');
  });

  test('两张图片超预算：较早的降级为图片文案，最新保留', () => {
    // 默认预算 700_000 字符：两张 400_000 的图片必触发降级。
    const older = fileOf('older.png', 'image/png', 'a'.repeat(400_000));
    const newer = fileOf('newer.png', 'image/png', 'b'.repeat(400_000));
    const messages = [userMessage('旧图', [older]), userMessage('新图', [newer])];
    ContextImageBudget.retainRecent(messages);
    const first = messages[0];
    assert.ok(first !== undefined);
    assert.equal(first.files, undefined, '旧图必须被省略');
    assert.match(first.content, /较早的图片附件已省略/u);
    assert.match(first.content, /view_image/u);
    assert.match(first.content, /older\.png/u);
    assert.equal(messages[1]?.files?.[0]?.name, 'newer.png', '最新图片无条件保留');
  });

  test('同一条消息含图片 + PDF：只删图片，PDF 与说明都保留', () => {
    const messages = [
      userMessage('混合附件', [
        fileOf('diagram.png', 'image/png', 'a'.repeat(400_000)),
        fileOf('spec.pdf', 'application/pdf', 'p'.repeat(800_000)),
      ]),
      userMessage('新图', [fileOf('newer.png', 'image/png', 'b'.repeat(400_000))]),
    ];
    ContextImageBudget.retainRecent(messages);
    const first = messages[0];
    assert.ok(first !== undefined);
    assert.equal(first.files?.length, 1);
    assert.equal(first.files?.[0]?.name, 'spec.pdf');
    assert.match(first.content, /文件附件完整保留/u);
    assert.match(first.content, /较早的图片附件已省略/u);
    assert.match(first.content, /diagram\.png/u);
    assert.doesNotMatch(first.content, /spec\.pdf/u);
  });
});
