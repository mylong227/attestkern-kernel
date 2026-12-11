import { CommentStripper } from './lib/commentStripper.ts';
/**
 * 构建产物门禁：`@attestkern/kernel/workbench-view` 必须保持**浏览器安全**。
 *
 * 从 dist/workbenchView.js 出发递归跟随运行时依赖，断言：
 *
 *   1. 图里没有 Node 内建（浏览器打包器会直接失败）；
 *   2. 图里没有 `workbenchHub` / `workbenchServer`（服务端设施留在宿主进程）；
 *   3. 非相对 specifier 必须在**显式浏览器安全 allowlist** 里（默认空：裸包名一律拒绝，
 *      fail-closed——「无法证明安全」不等于「安全」）；
 *   4. 入口可被 Node 真实加载，`SessionProjector.project` / `mergeEvents` 是可调用方法；
 *   5. 同输入两次投影逐字节一致（确定性承诺的最小冒烟）。
 *
 * 2026-11-08 审计 P1：旧实现只认 `from 'node:…'`，只跟随相对 `from` 边——**副作用导入**
 * （`import 'node:fs'`）、裸内建（`import 'fs'`）、动态 `import('node:fs')` 全都不在图里。
 * 现复用 `SourceGraph.importSpecifiers` 的三种形态扫描，并用 `module.builtinModules`
 * 判定内建成员（`fs` 与 `node:fs` 都算）。
 *
 * 用法：`node scripts/workbenchViewCheck.ts`（`npm run verify` 在 build 之后调用）。
 */
import { existsSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SourceGraph } from './lib/sourceGraph.ts';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const entry = resolve(root, 'dist/workbenchView.js');
const declaration = resolve(root, 'dist/workbenchView.d.ts');
const problems: string[] = [];

/** 浏览器安全的外部依赖 allowlist（当前为空：视图子路径承诺零第三方运行时依赖）。 */
const BROWSER_SAFE_ALLOWLIST = new Set<string>([]);

/** Node 内建判定：`node:` 前缀 + `builtinModules` 成员（含 `fs/promises` 这类子路径）。 */
const NODE_BUILTINS = new Set(
  builtinModules.flatMap((name) => [name, `node:${name}`]),
);

if (!existsSync(entry)) {
  console.error('[view:check] 缺 dist/workbenchView.js——先 npm run build');
  process.exit(1);
}
if (!existsSync(declaration)) {
  problems.push('缺 dist/workbenchView.d.ts（子路径的类型入口）');
}

const visited = new Set<string>();
/** 递归跟随运行时 import（三种形态），累计问题。 */
const walk = (file: string): void => {
  if (visited.has(file)) return;
  visited.add(file);
  const text = readFileSync(file, 'utf8');
  const label = relative(root, file).replaceAll('\\', '/');
  if (/\b(createServer|readFileSync|writeFileSync|readFile|writeFile|fetch)\b/.test(CommentStripper.strip(text))) {
    problems.push(`${label} contains I/O in the browser projection dependency graph`);
  }
  for (const specifier of SourceGraph.importSpecifiers(text)) {
    if (specifier.startsWith('.')) {
      const target = SourceGraph.resolveSpecifier(file, specifier);
      if (target === undefined) {
        problems.push(`${label} 引用的 ${specifier} 不存在`);
        continue;
      }
      walk(target);
      continue;
    }
    if (NODE_BUILTINS.has(specifier) || specifier.startsWith('node:')) {
      problems.push(`${label} 运行时 import ${specifier}`);
      continue;
    }
    if (BROWSER_SAFE_ALLOWLIST.has(specifier)) continue;
    problems.push(
      `${label} 运行时 import 非相对模块 ${specifier}（不在浏览器安全 allowlist 内，无法证明可打包）`,
    );
  }
};

walk(entry);

const files = ([...visited] as string[]).map((file) => relative(root, file).replaceAll('\\', '/'));
const serverFiles = files.filter((file) => /workbench(Hub|Server)\.js$/.test(file));
if (serverFiles.length > 0) {
  problems.push(`视图子路径运行时依赖了服务端模块：${serverFiles.join(', ')}`);
}

let module;
try {
  module = await import(pathToFileURL(entry).href);
} catch (error) {
  problems.push(`dist/workbenchView.js 无法加载：${error instanceof Error ? error.message : String(error)}`);
}
if (module !== undefined) {
  if (typeof module.SessionProjector.project !== 'function' || typeof module.SessionProjector.mergeEvents !== 'function') {
    problems.push('dist/workbenchView.js 未导出 SessionProjector');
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
