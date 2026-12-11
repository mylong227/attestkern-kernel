/**
 * 内容寻址附件判据（2026-11-08 审计 P2）：
 *  - 外置写入走「唯一临时文件 + rename」，目标名是 sha256；
 *  - 水合时复核摘要：文件被撕裂/替换 ⇒ 省略附件（fail-closed），而不是把错误字节送进模型；
 *  - 旧存档里非内容地址文件名保持兼容（无从校验）。
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'vitest';

import { AttachmentContentAddress } from '../../src/kernel/context/attachmentContentAddress.ts';
import { ContextAssembler } from '../../src/kernel/context/contextAssembler.ts';
import { SessionAttachmentSpiller } from '../../src/kernel/adapters/storage/sessionAttachmentSpiller.ts';
import type { FileAttachment } from '../../src/contracts/ports/model/fileAttachment.ts';
import type { ModelMessage } from '../../src/contracts/ports/model/modelMessage.ts';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';

const userEvent = (files: readonly FileAttachment[]): SessionEvent => ({
  id: 'u1',
  type: 'user',
  sessionId: 's',
  timestamp: new Date(0).toISOString(),
  payload: { content: '看这张图', files },
});

const firstUserFiles = (messages: readonly ModelMessage[]) => {
  const message = messages[0];
  assert.ok(message !== undefined);
  assert.equal(message.role, 'user');
  return message.files ?? [];
};

describe('SessionAttachmentSpiller + ContextAssembler 内容寻址校验（2026-11-08 审计 P2）', () => {
  test('外置写入内容地址，水合后字节与原始 base64 一致', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'attestkern-attach-'));
    try {
      const bytes = Buffer.alloc(80 * 1024, 7);
      const data = bytes.toString('base64');
      assert.ok(data.length > 64 * 1024, '夹具必须超过内存外置阈值');
      const spiller = new SessionAttachmentSpiller(dir);
      const spilled = await spiller.spillFiles('s', [
        { name: 'shot.png', mediaType: 'image/png', data },
      ]);
      const file = spilled[0];
      assert.ok(file !== undefined);
      assert.equal(file.data, undefined);
      assert.ok(file.path !== undefined);
      const expectedName = AttachmentContentAddress.nameOf(bytes, '.png');
      assert.equal(file.path, `attachments/${expectedName}`);
      assert.equal(
        AttachmentContentAddress.digestFromName(expectedName),
        AttachmentContentAddress.digestOf(bytes),
      );
      assert.ok(existsSync(join(dir, 'attachments', expectedName)), '附件必须落在内容地址上');

      const assembled = new ContextAssembler([], dir).build([userEvent(spilled)]);
      const hydrated = firstUserFiles(assembled);
      assert.equal(hydrated.length, 1);
      assert.equal(hydrated[0]?.data, data, '水合必须返回原始字节');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('内容地址摘要不符：warn + 省略该附件（不把撕裂字节送进模型）', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'attestkern-attach-bad-'));
    try {
      const bytes = Buffer.alloc(80 * 1024, 3);
      const name = AttachmentContentAddress.nameOf(bytes, '.png');
      const absolute = join(dir, 'attachments', name);
      mkdirSync(join(dir, 'attachments'), { recursive: true });
      // 先写正确内容，再模拟撕裂/被替换（长度相同、内容不同，sha256 必变）。
      writeFileSync(absolute, bytes);
      writeFileSync(absolute, Buffer.alloc(bytes.length, 9));
      const assembled = new ContextAssembler([], dir).build([
        userEvent([{ name: 'shot.png', mediaType: 'image/png', path: `attachments/${name}` }]),
      ]);
      assert.deepEqual(firstUserFiles(assembled), [], '摘要不符的附件必须被省略');
      assert.ok(readFileSync(absolute).length === bytes.length);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('非内容地址文件名（旧存档）无从校验：保持原样水合', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'attestkern-attach-legacy-'));
    try {
      const bytes = Buffer.from('legacy-bytes');
      mkdirSync(join(dir, 'attachments'), { recursive: true });
      writeFileSync(join(dir, 'attachments', 'manual.png'), bytes);
      const assembled = new ContextAssembler([], dir).build([
        userEvent([{ name: 'manual.png', mediaType: 'image/png', path: 'attachments/manual.png' }]),
      ]);
      const hydrated = firstUserFiles(assembled);
      assert.equal(hydrated.length, 1);
      assert.equal(hydrated[0]?.data, bytes.toString('base64'));
      assert.equal(AttachmentContentAddress.matches('manual.png', bytes), true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
