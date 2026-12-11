/**
 * 图片工具必须**读前**拒绝超大文件（2026-11-10 内存审计回归）。
 *
 * 旧实现先 `readFile` 整读、之后才判 5 MiB——模型可用一次 `view_image` 把工作区里任意
 * 大的文件（自己刚生成的日志/产物）整份读进内存再被拒绝，一次调用即可 OOM。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { ViewImageTool } from '../../src/kernel/adapters/tool/media/viewImageTool.ts';

test('超过读前上限的文件在 readFile 之前被拒绝', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-view-image-'));
  try {
    const target = join(root, 'huge.png');
    writeFileSync(target, '');
    // 用 truncate 造大文件（不实际写数据，避免测试本身分配 64 MiB）。
    truncateSync(target, ViewImageTool.MAX_READ_BYTES + 1);
    const tool = new ViewImageTool(root);
    const result = await tool.handle(
      { id: 'c1', name: 'view_image', arguments: { path: 'huge.png' } },
      { sessionId: 's', workspaceRoot: root },
    );
    assert.equal(result.ok, false, '超大文件必须失败');
    assert.match(result.error ?? '', /超过可读取上限/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
