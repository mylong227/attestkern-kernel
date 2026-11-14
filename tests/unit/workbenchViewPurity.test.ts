/**
 * 单元测试：`@omniharness/kernel/workbench-view` 子路径的**浏览器安全**判据。
 *
 * 承诺：该子路径只含纯投影函数——零 `node:` 内建、零 I/O，可被前端打包器直接打包。
 * 这是机器可检的：遍历子路径 re-export 链上的源文件，断言无 `node:` import、无
 * createServer/fetch 等运行时 I/O 出现（m6-workbench-bridge 的文档口径由此兜底）。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { test } from 'vitest';

import { SessionProjector } from '../../src/workbench-view.ts';
import type { SessionEvent } from '../../src/index.ts';

/** 运行时 import/export 边（`import type` / `export type` 被 erasable-syntax 擦除，不算边）。 */
const RUNTIME_EDGE = /(?:^|\n)\s*(?:export|import)\s+(?!type\b)[^;]*?\sfrom\s+['"](\.[^'"]+)['"]/g;

/** 去掉块注释与行注释：只检查真正会执行的代码（注释里写 `fetch` 不算 I/O）。 */
const stripComments = (text: string): string => {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

/** 从入口出发，递归收集**运行时** re-export/import 图（相对路径解析到 .ts）。 */
const runtimeGraph = (entry: string): readonly string[] => {
  const visited = new Set<string>();
  const walk = (file: string): void => {
    if (visited.has(file)) return;
    visited.add(file);
    const text = readFileSync(file, 'utf8');
    assert.ok(!/from\s+['"]node:/.test(text), `${file} 不得 import node: 内建`);
    assert.ok(
      !/\b(createServer|readFileSync|writeFileSync|readFile|writeFile|fetch)\b/.test(stripComments(text)),
      `${file} 不得出现 I/O 调用（注释除外）`,
    );
    for (const match of text.matchAll(RUNTIME_EDGE)) {
      const specifier = match[1];
      if (specifier === undefined) continue;
      const base = resolve(dirname(file), specifier);
      walk(base.endsWith('.ts') ? base : `${base}.ts`);
    }
  };
  walk(resolve(entry));
  return [...visited];
}

test('workbench-view 子路径浏览器安全：**运行时** re-export 图零 node: import、零 I/O 调用', () => {
  const graph = runtimeGraph('src/workbench-view.ts');
  const rel = graph.map((file) => file.replaceAll('\\', '/').split('/src/')[1] ?? file).sort();
  // 图里只允许纯投影与纯常量契约：任何服务器模块（node:http / hub / server）被拖进来都会
  // 让浏览器打包器失败。`compactionMarker` / `retrievalContextPort` 都是纯常量+类型契约
  // （后者 M60：检索供给审计标记的单一来源）。
  assert.deepEqual(rel, [
    'contracts/ports/context/compactionMarker.ts',
    'contracts/ports/context/retrievalContextPort.ts',
    'kernel/workbench/projectSession.ts',
    'workbench-view.ts',
  ]);
  assert.ok(
    !graph.some((file) => /workbench(Hub|Server)\.ts$/.test(file)),
    '视图子路径不得运行时依赖 workbenchHub/workbenchServer',
  );
});

test('workbench-view 在 Node 侧功能完好（同构口径）：投影 + 合并可直接调用', () => {
  const events: SessionEvent[] = [
    { id: 'i1', type: 'user', sessionId: 's', timestamp: 't1', seq: 1, payload: { content: 'a' } },
  ];
  const state = SessionProjector.project(events);
  assert.equal(state.messages[0]?.content, 'a');
  assert.equal(SessionProjector.mergeEvents(events, events).length, 1, '按 id 去重');
});
