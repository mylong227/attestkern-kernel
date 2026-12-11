/**
 * 覆盖补收口（批次 400b）：`context/projectInstructions.ts` 残余分支。
 *
 * 基线（rows11）：4 语句 / 6 分支。补的是：`home: ''`（显式关闭用户级扫描）在缓存键里
 * 归一成空串；并删除三处结构不可达兜底（map 必非空的 oldest 判空、正则组必存在的 `?? ''`、
 * groups[level] 必存在的 `?? []`、selected ⊆ chunks 的 undefined 续跳）。
 */
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import type { InstructionReader } from '../../../../src/kernel/context/projectInstructions.ts';
import { ProjectInstructions } from '../../../../src/kernel/context/projectInstructions.ts';

const readerOf = (files: Readonly<Record<string, string>>): InstructionReader => {
  return async (path: string): Promise<string> => {
    const body = files[path];
    if (body === undefined) throw new Error(`ENOENT ${path}`);
    return body;
  };
};

test('loadProjectInstructionsCached：home 显式空串 ⇒ 缓存键归一为空串', async () => {
  ProjectInstructions.clearProjectInstructionsCache();
  const workspace = join(tmpdir(), 'attestkern-400b-pi-ws');
  const read = readerOf({ [join(workspace, 'AGENTS.md')]: '显式关闭用户级' });
  const options = { workspaceRoot: workspace, home: '', read };
  const first = await ProjectInstructions.loadProjectInstructionsCached(options, 60_000);
  const second = await ProjectInstructions.loadProjectInstructionsCached(options, 60_000);
  assert.ok(first !== null && first.content.includes('显式关闭用户级'));
  assert.equal(first, second, '同一键（home 归一为空串）必须命中缓存');
  ProjectInstructions.clearProjectInstructionsCache();
});
