/**
 * 契约测试只经公开入口（2026-11-07 审计 P1-47 的机检）。
 *
 * `tests/contract/` 的价值在于「像外部消费者一样使用公开面」：一旦深路径导入
 * `src/kernel/**` 或 `src/contracts/ports/**` 的内部实现，测试就与内部结构耦合，
 * 重构时既拦不住真实回归、又会制造假失败。本判据扫描契约测试的 import，只允许
 * 公开入口模块。
 *
 * 2026-11-08 审计 P2 收紧：
 *  - 允许集不再手写——从 `package.json#exports` 现算（`.x` → `src/x.ts`，`.` → `src/index.ts`，
 *    跳过 `./package.json` 与通配）。旧名单既把 `src/protocols/` **整目录**当公开（只有部分
 *    文件真的有 exports 承诺），又漏了 `src/eval.ts` / `src/maintenance.ts`——两个都已显式导出；
 *  - 扫描三种 import 形态（`from` / 副作用 / 动态），不再只认单引号 `from '...'`。
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { test } from 'vitest';

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const CONTRACT_DIR = join(REPO, 'tests', 'contract');

/** `scripts/lib/sourceGraph.mjs` 的最小类型面（JS 门禁脚本无 .d.ts，动态 import 取结构）。 */
interface SourceGraphLike {
  importSpecifiers(text: string): readonly string[];
}

/** 动态加载共享扫描器（scripts/ 不在 tsconfig.test 的 include 内，走运行时 import）。 */
const loadSourceGraph = async (): Promise<SourceGraphLike> => {
  const url = pathToFileURL(join(REPO, 'scripts', 'lib', 'sourceGraph.mjs')).href;
  const module = (await import(url)) as { SourceGraph: SourceGraphLike };
  return module.SourceGraph;
};

/**
 * 从 `package.json#exports` 派生公开入口的 src 相对路径集合。
 *
 * @returns {ReadonlySet<string>} 以 `../../src/` 开头的允许 specifier 集合。
 */
const publicEntrySources = (): ReadonlySet<string> => {
  const pkg = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')) as {
    exports?: Record<string, unknown>;
  };
  const sources = new Set<string>();
  for (const [key, value] of Object.entries(pkg.exports ?? {})) {
    if (key === './package.json' || key.includes('*')) continue;
    const target =
      typeof value === 'string' ? value : (value as { default?: unknown } | undefined)?.default;
    if (typeof target !== 'string' || !target.startsWith('./dist/') || !target.endsWith('.js')) continue;
    const relativeSource = target.slice('./dist/'.length).replace(/\.js$/u, '.ts');
    sources.add(`../../src/${relativeSource}`);
  }
  sources.add('../../src/index.ts');
  return sources;
};

test('契约测试只从公开入口导入（深路径导入立即变红）', async () => {
  const graph = await loadSourceGraph();
  const allowed = publicEntrySources();
  // 自证：允许集必须来自 exports（不是短名单），且覆盖此前漏掉的两个显式入口。
  assert.ok(allowed.size > 10, `公开入口集合必须由 package.json#exports 派生（当前 ${allowed.size} 条）`);
  assert.ok(allowed.has('../../src/eval.ts'), 'exports 的 ./eval 必须自动进入允许集');
  assert.ok(allowed.has('../../src/maintenance.ts'), 'exports 的 ./maintenance 必须自动进入允许集');

  const violations: string[] = [];
  for (const file of readdirSync(CONTRACT_DIR).filter((name) => name.endsWith('.test.ts'))) {
    const source = readFileSync(join(CONTRACT_DIR, file), 'utf8');
    for (const specifier of graph.importSpecifiers(source)) {
      if (!specifier.startsWith('../../src/')) continue;
      if (allowed.has(specifier)) continue;
      violations.push(`${file}: ${specifier}`);
    }
  }
  assert.deepEqual(violations, [], `契约测试不得深路径导入内部实现：\n${violations.join('\n')}`);
});
