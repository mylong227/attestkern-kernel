/**
 * 长时程 progress 裁剪判据（2026-11-08 审计 P3）：
 * 上限是字节口径，裁剪必须按 UTF-8 完整码点从尾部取，结果字节数不得超限；
 * 写入走原子替换（崩溃不会留下半截文件）。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'vitest';

import { LongHorizonProtocol } from '../../src/kernel/autonomy/longHorizonProtocol.ts';

const MAX_PROGRESS_BYTES = 256 * 1024;

describe('LongHorizonProtocol progress 裁剪（2026-11-08 审计 P3）', () => {
  test('CJK 进度超过上限后按字节裁剪，结果 <= 256 KiB 且无乱码', () => {
    const root = mkdtempSync(join(tmpdir(), 'attestkern-progress-'));
    try {
      const protocol = new LongHorizonProtocol({ workspaceRoot: root, slug: 'cjk-progress' });
      const note = '汉'.repeat(400);
      // 每条约 1.2 KB；250 条 ≈ 300 KB，必然触发裁剪。
      for (let index = 0; index < 250; index += 1) {
        assert.equal(protocol.appendProgress(note), true);
      }
      const file = join(root, '.attestkern', 'tasks', 'cjk-progress', 'progress.md');
      const bytes = readFileSync(file);
      assert.ok(
        bytes.length <= MAX_PROGRESS_BYTES,
        `progress.md 为 ${String(bytes.length)} 字节，超过上限 ${String(MAX_PROGRESS_BYTES)}`,
      );
      assert.equal(statSync(file).size, bytes.length);
      const text = bytes.toString('utf8');
      assert.ok(text.includes('汉'), '裁剪后仍保留最近的 CJK 正文');
      assert.ok(!text.includes('\uFFFD'), '不得从码点中间切断产生替换字符');
      assert.ok(text.includes('较早记录已裁剪'), '裁剪应留可观测说明');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
