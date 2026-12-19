/**
 * 覆盖补收口（批次 400b）：`context/projectInstructions.ts` 残余分支。
 *
 * 基线（rows11）：4 语句 / 6 分支。补的是：`home: ''`（显式关闭用户级扫描）在缓存键里
 * 归一成空串；缓存由 Runtime 级 loader 实例持有（阶段2 步骤2），不再有静态后门。
 */
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import type { InstructionReader } from '../../../../src/kernel/context/projectInstructions.ts';
import {
  ProjectInstructionsLoader,
  DEFAULT_INSTRUCTIONS_TTL_MS,
  MAX_INSTRUCTIONS_CACHE_KEYS,
} from '../../../../src/kernel/context/projectInstructions/projectInstructionsLoader.ts';

const readerOf = (files: Readonly<Record<string, string>>): InstructionReader => {
  return async (path: string): Promise<string> => {
    const body = files[path];
    if (body === undefined) throw new Error(`ENOENT ${path}`);
    return body;
  };
};

test('loadCached：home 显式空串 ⇒ 缓存键归一为空串', async () => {
  const workspace = join(tmpdir(), 'attestkern-400b-pi-ws');
  const read = readerOf({ [join(workspace, 'AGENTS.md')]: '显式关闭用户级' });
  const loader = new ProjectInstructionsLoader(
    read,
    DEFAULT_INSTRUCTIONS_TTL_MS,
    MAX_INSTRUCTIONS_CACHE_KEYS,
  );
  const options = { workspaceRoot: workspace, home: '' };
  const first = await loader.loadCached(options);
  const second = await loader.loadCached(options);
  assert.ok(first !== null && first.content.includes('显式关闭用户级'));
  assert.equal(first, second, '同一键（home 归一为空串）必须命中缓存');
  loader.close();
});
