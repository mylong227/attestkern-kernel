/**
 * CR4（R4/p18-5）：UTF-8 BOM 口径——**读入剥 BOM、回写保留原 BOM 策略**。
 *
 * 旧实现（`WorkspaceFileCoordinator.loadText` 直接 `buffer.toString('utf8')` + 各处
 * `readFile(..., 'utf8')`）从不剥 BOM：
 *  - `apply_patch` 改不了带 BOM 文件的首个 hunk（hunk 首行有不可见 `\uFEFF`，必然失配）；
 *  - 整文件回写（edit / write_file）把 BOM 静默丢掉。
 * 本仓配置侧早已为此单列 `TextBom`（「BOM 项目配置可绕过 restricted」），fs 工具族此前是
 * 第二份口径的缺失。判据：带 BOM 文件可打补丁、且 BOM 不丢。
 */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { ApplyPatchTool } from '../../src/kernel/adapters/tool/fs/applyPatchTool.ts';
import { EditFileTool } from '../../src/kernel/adapters/tool/fs/editFileTool.ts';
import { WorkspaceFileCoordinator } from '../../src/kernel/adapters/tool/fs/workspaceFileCoordinator.ts';
import { TextBom } from '../../src/kernel/util/textBom.ts';
import type { ToolCall } from '../../src/contracts/ports/tool/tool/toolCall.ts';
import type { ToolContext } from '../../src/contracts/ports/tool/tool/toolContext.ts';

const BOM = TextBom.MARK;
const ORIGINAL = `${BOM}alpha\nbravo\n`;

const ctxOf = (root: string): ToolContext => ({ sessionId: 's-bom', workspaceRoot: root });

const callOf = (name: string, args: Record<string, unknown>): ToolCall => ({
  id: `c-${name}`,
  name,
  arguments: args,
});

/** 在临时工作区里放一个带 BOM 的文件执行，收尾清掉协调器缓存。 */
const withBomTemp = async <T>(fn: (dir: string, file: string) => Promise<T>): Promise<T> => {
  const dir = await mkdtemp(join(tmpdir(), 'attestkern-bom-'));
  try {
    await writeFile(join(dir, 'a.txt'), ORIGINAL, 'utf8');
    return await fn(dir, join(dir, 'a.txt'));
  } finally {
    WorkspaceFileCoordinator.forget(dir);
    await rm(dir, { recursive: true, force: true });
  }
};

test('CR4/p18-5：带 BOM 文件的首个 hunk 能应用，且回写保留 BOM', async () => {
  await withBomTemp(async (dir, file) => {
    const patch = [
      '--- a/a.txt',
      '+++ b/a.txt',
      '@@ -1,2 +1,2 @@',
      ' alpha',
      '-bravo',
      '+BRAVO',
      '',
    ].join('\n');
    const result = await new ApplyPatchTool(dir).handle(
      callOf('apply_patch', { patch }),
      ctxOf(dir),
    );
    assert.equal(result.ok, true, result.error);
    const after = await readFile(file, 'utf8');
    assert.equal(TextBom.has(after), true, 'BOM 不得丢失');
    assert.equal(TextBom.strip(after), 'alpha\nBRAVO\n', '首个 hunk 必须命中（BOM 已剥）');
  });
});

test('CR4/p18-5：edit 在带 BOM 文件上命中首个锚点，且回写保留 BOM', async () => {
  await withBomTemp(async (dir, file) => {
    const result = await new EditFileTool(dir).handle(
      callOf('edit', { path: 'a.txt', old_string: 'alpha', new_string: 'ALPHA' }),
      ctxOf(dir),
    );
    assert.equal(result.ok, true, result.error);
    const after = await readFile(file, 'utf8');
    assert.equal(TextBom.has(after), true, 'BOM 不得丢失');
    assert.equal(TextBom.strip(after), 'ALPHA\nbravo\n');
  });
});

test('CR4/p18-5：无 BOM 的文件不会被写入 BOM（保留原策略的另一半）', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'attestkern-bom-plain-'));
  try {
    const file = join(dir, 'a.txt');
    await writeFile(file, 'alpha\nbravo\n', 'utf8');
    const result = await new EditFileTool(dir).handle(
      callOf('edit', { path: 'a.txt', old_string: 'bravo', new_string: 'BRAVO' }),
      ctxOf(dir),
    );
    assert.equal(result.ok, true, result.error);
    const after = await readFile(file, 'utf8');
    assert.equal(TextBom.has(after), false, '无 BOM 的文件不得被加上 BOM');
    assert.equal(after, 'alpha\nBRAVO\n');
  } finally {
    WorkspaceFileCoordinator.forget(dir);
    await rm(dir, { recursive: true, force: true });
  }
});
