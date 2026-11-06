/**
 * 构建产物门禁：`@omniharness/kernel/workbench-view` 必须保持**浏览器安全**。
 *
 * 为什么单元测试之外还要这一道：`workbenchViewPurity` 检查的是 `src` 的运行时
 * re-export 图；真正发给消费者的是 `dist`——`tsc` 会把 `.ts` 说明符改写成 `.js`，
 * 也可能因为新增依赖把 `node:http` 拖进图里。本脚本从 `dist/workbench-view.js`
 * 出发递归跟随运行时 import，断言：
 *
 *   1. 图里没有 `node:` 内建（浏览器打包器会直接失败）；
 *   2. 图里没有 `workbenchHub` / `workbenchServer`（服务端设施留在宿主进程）；
 *   3. 入口可被 Node 真实加载，`SessionProjector.project` / `mergeEvents` 是可调用方法；
 *   4. 同输入两次投影逐字节一致（确定性承诺的最小冒烟）。
 *
 * 用法：`node scripts/workbenchViewCheck.mjs`（`npm run verify` 在 build 之后调用）。
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const entry = resolve(root, 'dist/workbench-view.js');
const declaration = resolve(root, 'dist/workbench-view.d.ts');
const problems = [];

if (!existsSync(entry)) {
  console.error('[view:check] 缺 dist/workbench-view.js——先 npm run build');
  process.exit(1);
}
if (!existsSync(declaration)) {
  problems.push('缺 dist/workbench-view.d.ts（子路径的类型入口）');
}

/** 运行时 import/export 边（构建产物里不应有 `import type`，但防御性保留）。 */
const RUNTIME_EDGE =
  /(?:^|\n)\s*(?:export|import)\s+(?!type\b)[^;]*?\sfrom\s+['"](\.[^'"]+)['"]/g;

const visited = new Set();
const walk = (file) => {
  if (visited.has(file)) return;
  visited.add(file);
  const text = readFileSync(file, 'utf8');
  for (const match of text.matchAll(/from\s+['"](node:[^'"]+)['"]/g)) {
    problems.push(`${relative(root, file)} 运行时 import ${match[1]}`);
  }
  for (const match of text.matchAll(RUNTIME_EDGE)) {
    const specifier = match[1];
    if (specifier === undefined) continue;
    const target = resolve(dirname(file), specifier);
    if (!existsSync(target)) {
      problems.push(`${relative(root, file)} 引用的 ${specifier} 不存在`);
      continue;
    }
    walk(target);
  }
};

walk(entry);

const files = [...visited].map((file) => relative(root, file).replaceAll('\\', '/'));
const serverFiles = files.filter((file) => /workbench(Hub|Server)\.js$/.test(file));
if (serverFiles.length > 0) {
  problems.push(`视图子路径运行时依赖了服务端模块：${serverFiles.join(', ')}`);
}

let module;
try {
  module = await import(pathToFileURL(entry).href);
} catch (error) {
  problems.push(`dist/workbench-view.js 无法加载：${error instanceof Error ? error.message : String(error)}`);
}
if (module !== undefined) {
  if (typeof module.SessionProjector.project !== 'function' || typeof module.SessionProjector.mergeEvents !== 'function') {
    problems.push('dist/workbench-view.js 未导出 SessionProjector');
  } else {
    const events = [
      {
        id: 'view-check-1',
        type: 'user',
        sessionId: 'view-check',
        timestamp: '2026-11-04T00:00:00.000Z',
        seq: 1,
        payload: { content: 'browser-safe' },
      },
    ];
    const first = JSON.stringify(module.SessionProjector.project(events));
    const second = JSON.stringify(module.SessionProjector.project(events));
    if (first !== second) problems.push('SessionProjector.project 同输入两次投影不一致');
    if (module.SessionProjector.mergeEvents(events, events).length !== 1) problems.push('mergeEvents 未按 id 去重');
  }
}

if (problems.length > 0) {
  console.error('[view:check] FAIL');
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}
console.log(`[view:check] OK —— 运行时图 ${files.length} 文件（${files.join(', ')}），零 node: / 零服务端依赖`);
