#!/usr/bin/env node
/**
 * 应用导入迁移计划（`npm run consumer:plan`）。
 *
 * 只读扫描应用仓，把 `@omniharness/kernel/<spec>` 分成：
 *  - contracts 且已被 `src/contracts/public.ts` 覆盖 → 可直接迁到 `@omniharness/kernel/contracts`；
 *  - contracts 未覆盖 → 先补桶；
 *  - adapters / protocols / kernel 内部 → 需要新增语义桶或保留深路径（consumer:check 棘轮）。
 *
 * 不修改应用仓：输出迁移批次，供应用侧 codemod/评审使用。
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SourceGraph } from './lib/sourceGraph.ts';

/** 包名前缀。 */
const PACKAGE_NAME = '@omniharness/kernel';
/** 导入正则。 */
const IMPORT_RE = new RegExp(`${PACKAGE_NAME}/([A-Za-z0-9_./-]+)`, 'g');

/** curated 语义入口（不需要迁移）。 */
const CURATED_ENTRIES = new Set([
  'contracts',
  'adapters',
  'runtime',
  'protocols',
  'embed',
  'tools',
  'receipts',
  'sandbox',
  'governance',
  'mcp',
  'agui',
  'workbench',
  'workbench-view',
  'maintenance',
  'eval',
  'omniError',
  'package.json',
]);

/** 迁移分类计数。 */
interface PlanCounts {
  readonly contractsCovered: readonly string[];
  readonly contractsUncovered: readonly string[];
  readonly adaptersCovered: readonly string[];
  readonly adaptersUncovered: readonly string[];
  readonly protocolsCovered: readonly string[];
  readonly protocolsUncovered: readonly string[];
  readonly runtimeCovered: readonly string[];
  readonly runtimeUncovered: readonly string[];
  readonly curated: readonly string[];
}

/** 应用导入迁移计划。 */
class ConsumerPlan {
  private constructor() {}

  /**
   * 解析应用仓根。
   *
   * @param kernelRoot 内核仓根。
   * @returns 应用仓根；找不到 undefined。
   */
  private static resolveAppRoot(kernelRoot: string): string | undefined {
    const explicit = process.env['OMNI_APP_REPO'];
    if (explicit !== undefined && explicit !== '') {
      return existsSync(join(explicit, 'src')) ? resolve(explicit) : undefined;
    }
    const sibling = resolve(kernelRoot, '..', 'omniharness-app');
    return existsSync(join(sibling, 'src')) ? sibling : undefined;
  }

  /**
   * 扫描应用导入（去重排序）。
   *
   * @param appRoot 应用仓根。
   * @returns spec 列表。
   */
  private static collectSpecs(appRoot: string): string[] {
    const specs = new Set<string>();
    for (const file of SourceGraph.walkSources(join(appRoot, 'src'), {
      extensions: ['.ts', '.tsx'],
      skipDeclarationFiles: true,
    })) {
      const text = readFileSync(file, 'utf8');
      for (const match of text.matchAll(IMPORT_RE)) {
        const spec = match[1];
        if (spec !== undefined && spec !== '') specs.add(spec);
      }
    }
    return [...specs].sort((left, right) => left.localeCompare(right));
  }

  /**
   * 读取 contracts 桶覆盖的模块（相对 contracts 根，去 `.ts`）。
   *
   * @param kernelRoot 内核仓根。
   * @returns 模块路径集合。
   */
  private static coveredModules(kernelRoot: string): Set<string> {
    const text = readFileSync(join(kernelRoot, 'src', 'contracts', 'public.ts'), 'utf8');
    const covered = new Set<string>();
    for (const match of text.matchAll(/from '\.\/([^']+)\.ts'/g)) {
      const module = match[1];
      if (module !== undefined) covered.add(module);
    }
    return covered;
  }

  /**
   * 读取 adapters 桶覆盖的模块（`adapters/...`）。
   *
   * @param kernelRoot 内核仓根。
   * @returns 模块路径集合。
   */
  private static coveredAdapters(kernelRoot: string): Set<string> {
    const text = readFileSync(join(kernelRoot, 'src', 'adapters-public.ts'), 'utf8');
    const covered = new Set<string>();
    for (const match of text.matchAll(/from '\.\/kernel\/([^']+)\.ts'/g)) {
      const module = match[1];
      if (module !== undefined) covered.add(module);
    }
    return covered;
  }

  /**
   * 读取 protocols 桶覆盖的模块。
   *
   * @param kernelRoot 内核仓根。
   * @returns 模块路径集合。
   */
  private static coveredProtocols(kernelRoot: string): Set<string> {
    const text = readFileSync(join(kernelRoot, 'src', 'protocols-public.ts'), 'utf8');
    const covered = new Set<string>();
    for (const match of text.matchAll(/from '\.\/([^']+)\.ts'/g)) {
      const module = match[1];
      if (module !== undefined) covered.add(module);
    }
    return covered;
  }

  /**
   * 读取 runtime 桶覆盖的模块。
   *
   * @param kernelRoot 内核仓根。
   * @returns 模块路径集合。
   */
  private static coveredRuntime(kernelRoot: string): Set<string> {
    const text = readFileSync(join(kernelRoot, 'src', 'runtime-public.ts'), 'utf8');
    const covered = new Set<string>();
    for (const match of text.matchAll(/from '\.\/([^']+)\.ts'/g)) {
      const module = match[1];
      if (module !== undefined) covered.add(module);
    }
    return covered;
  }

  /**
   * 分类导入。
   *
   * @param specs 导入 spec。
   * @param covered contracts 桶覆盖模块。
   * @param adapters adapters 桶覆盖模块。
   * @param protocols protocols 桶覆盖模块。
   * @param runtime runtime 桶覆盖模块。
   * @returns 分类计数。
   */
  private static classify(
    specs: readonly string[],
    covered: ReadonlySet<string>,
    adapters: ReadonlySet<string>,
    protocols: ReadonlySet<string>,
    runtime: ReadonlySet<string>,
  ): PlanCounts {
    const contractsCovered: string[] = [];
    const contractsUncovered: string[] = [];
    const adaptersCovered: string[] = [];
    const adaptersUncovered: string[] = [];
    const protocolsCovered: string[] = [];
    const protocolsUncovered: string[] = [];
    const runtimeCovered: string[] = [];
    const runtimeUncovered: string[] = [];
    const curated: string[] = [];
    for (const spec of specs) {
      if (spec.startsWith('contracts/')) {
        const module = spec.slice('contracts/'.length).replace(/\.js$/, '');
        (covered.has(module) ? contractsCovered : contractsUncovered).push(spec);
        continue;
      }
      if (spec.startsWith('kernel/adapters/')) {
        const module = spec.slice('kernel/'.length).replace(/\.js$/, '');
        (adapters.has(module) ? adaptersCovered : adaptersUncovered).push(spec);
        continue;
      }
      if (CURATED_ENTRIES.has(spec.replace(/\.js$/, ''))) {
        curated.push(spec);
        continue;
      }
      if (spec.startsWith('protocols/')) {
        (protocols.has(spec.replace(/\.js$/, '')) ? protocolsCovered : protocolsUncovered).push(spec);
        continue;
      }
      (runtime.has(spec.replace(/\.js$/, '')) ? runtimeCovered : runtimeUncovered).push(spec);
    }
    return {
      contractsCovered,
      contractsUncovered,
      adaptersCovered,
      adaptersUncovered,
      protocolsCovered,
      protocolsUncovered,
      runtimeCovered,
      runtimeUncovered,
      curated,
    };
  }

  /**
   * CLI 入口。
   *
   * @param argv 参数（可选内核根）。
   * @returns 退出码。
   */
  public static run(argv: readonly string[]): number {
    const positional = argv.find((argument) => !argument.startsWith('--'));
    const kernelRoot = resolve(positional ?? '.');
    const appRoot = ConsumerPlan.resolveAppRoot(kernelRoot);
    if (appRoot === undefined) {
      console.log('[consumer:plan] SKIP —— 未找到应用仓（OMNI_APP_REPO 或兄弟目录）');
      return 0;
    }
    const specs = ConsumerPlan.collectSpecs(appRoot);
    const plan = ConsumerPlan.classify(
      specs,
      ConsumerPlan.coveredModules(kernelRoot),
      ConsumerPlan.coveredAdapters(kernelRoot),
      ConsumerPlan.coveredProtocols(kernelRoot),
      ConsumerPlan.coveredRuntime(kernelRoot),
    );
    console.log(`[consumer:plan] 应用深路径导入 ${String(specs.length)} 条：`);
    console.log(`  可立即迁移到 ./contracts：${String(plan.contractsCovered.length)} 条`);
    console.log(`  contracts 未覆盖（先补桶）：${String(plan.contractsUncovered.length)} 条`);
    console.log(`  可立即迁移到 ./adapters：${String(plan.adaptersCovered.length)} 条`);
    console.log(`  adapters 未覆盖（先补桶）：${String(plan.adaptersUncovered.length)} 条`);
    console.log(`  可立即迁移到 ./protocols：${String(plan.protocolsCovered.length)} 条`);
    console.log(`  protocols 未覆盖（先补桶）：${String(plan.protocolsUncovered.length)} 条`);
    console.log(`  可立即迁移到 ./runtime：${String(plan.runtimeCovered.length)} 条`);
    console.log(`  runtime 未覆盖（先补桶）：${String(plan.runtimeUncovered.length)} 条`);
    console.log(`  已是 curated 入口（无需迁移）：${String(plan.curated.length)} 条`);
    if (plan.contractsUncovered.length > 0) {
      console.log('\n未覆盖 contracts：');
      for (const spec of plan.contractsUncovered) console.log(`  - ${spec}`);
    }
    return 0;
  }
}

if (process.argv[1] !== undefined) {
  const entry = resolve(process.argv[1]);
  const self = resolve(fileURLToPath(import.meta.url));
  if (entry.toLowerCase() === self.toLowerCase()) {
    process.exit(ConsumerPlan.run(process.argv.slice(2)));
  }
}
