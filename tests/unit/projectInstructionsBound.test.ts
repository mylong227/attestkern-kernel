/**
 * 常驻指令读取必须**读前**判体积（2026-11-10 读前上限收尾）。
 *
 * 旧实现先 `readFile` 整读、之后才在合并阶段应用总字节预算：一个异常大的 AGENTS.md
 * 会先整份进内存。现默认读取器先 `stat`，超过预算直接跳过（fail-closed）。
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { ProjectInstructions } from '../../src/kernel/context/projectInstructions.ts';

test('小指令文件正常纳入；超过总预算的文件在读取前被跳过', async () => {
  const root = await mkdtemp(join(tmpdir(), 'attestkern-instr-bound-'));
  const home = join(root, 'home');
  const work = join(root, 'work');
  try {
    await mkdir(home, { recursive: true });
    await mkdir(work, { recursive: true });
    await writeFile(join(work, 'AGENTS.md'), '先读配置，再改代码。\n', 'utf8');
    const small = await ProjectInstructions.loadProjectInstructions({
      workspaceRoot: work,
      cwd: work,
      home,
      maxBytes: 1024,
      includeLlmsTxt: false,
    });
    assert.ok(small !== null);
    assert.match(small.content, /先读配置/u);

    // 稀疏大文件：只改 EOF，不实际分配数据；读取器若先整读会一次性分配 10 MiB。
    const workLarge = join(root, 'work-large');
    await mkdir(workLarge, { recursive: true });
    await writeFile(join(workLarge, 'AGENTS.md'), '', 'utf8');
    await truncate(join(workLarge, 'AGENTS.md'), 10 * 1024 * 1024);
    const large = await ProjectInstructions.loadProjectInstructions({
      workspaceRoot: workLarge,
      cwd: workLarge,
      home,
      maxBytes: 1024,
      includeLlmsTxt: false,
    });
    assert.equal(large, null, '超预算文件必须被跳过（不得整读后截断）');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
