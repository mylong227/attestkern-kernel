/**
 * 单元测试：`@omniharness/kernel/workbench-view` 子路径的**浏览器安全**判据。
 *
 * 承诺：该子路径只含纯投影函数——零 `node:` 内建、零 I/O，可被前端打包器直接打包。
 * 这是机器可检的：遍历子路径 re-export 链上的源文件，断言无 `node:` import、无
 * createServer/fetch 等运行时 I/O 出现（m6-workbench-bridge 的文档口径由此兜底）。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'vitest';

import { mergeEvents, projectSession } from '../../src/workbench-view.ts';
import type { SessionEvent } from '../../src/index.ts';

test('workbench-view 子路径浏览器安全：re-export 链零 node: import、零 I/O 调用', () => {
  const files = [
    'src/workbench-view.ts',
    'src/kernel/workbench/projectSession.ts',
  ];
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    assert.ok(!/from\s+['"]node:/.test(text), `${file} 不得 import node: 内建`);
    assert.ok(!/\b(createServer|readFileSync|writeFileSync|fetch)\b/.test(text.replace(/^[\s*]*\*.*$/gm, '')),
      `${file} 不得出现 I/O 调用（注释除外）`);
  }
});

test('workbench-view 在 Node 侧功能完好（同构口径）：投影 + 合并可直接调用', () => {
  const events: SessionEvent[] = [
    { id: 'i1', type: 'user', sessionId: 's', timestamp: 't1', seq: 1, payload: { content: 'a' } },
  ];
  const state = projectSession(events);
  assert.equal(state.messages[0]?.content, 'a');
  assert.equal(mergeEvents(events, events).length, 1, '按 id 去重');
});
