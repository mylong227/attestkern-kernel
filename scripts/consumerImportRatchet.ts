#!/usr/bin/env node
/**
 * 应用深路径导入棘轮（`npm run consumer:check`）。
 *
 * 背景（2026-11-22 包结构收敛）：`package.json#exports` 的 243 条深路径全部来自应用仓
 * 实际导入——它们是**当前消费面**，不是内核愿意长期承诺的 API。本脚本把「深路径导入数」
 * 钉成只减不增的基线：
 *
 *  - 新增一条 `@omniharness/kernel/<深路径>`（不在基线内）即失败——新代码必须走 curated
 *    子路径，或在迁移 ADR 里显式更新基线；
 *  - 应用减少导入（迁移到 curated）时提示运行 `--update` 下调基线；
 *  - 基线只降不升（`--update` 拒绝新增；`--force` 才允许并打印警告）。
 *
 * 用法：
 *   node scripts/consumerImportRatchet.ts            # 校验（默认）
 *   node scripts/consumerImportRatchet.ts --update   # 按当前导入下调基线
 *   node scripts/consumerImportRatchet.ts --update --force  # 显式接受新增（需在提交说明写理由）
 *
 * 应用仓缺失：SKIP（exit 0）；显式 `OMNI_APP_CONTRACT_REQUIRED=1` 时失败。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SourceGraph } from './lib/sourceGraph.ts';

/** 基线文件（相对内核仓根）。 */
const BASELINE_PATH = join('defaults', 'app-imports-baseline.json');
/** 包名（子路径导入前缀）。 */
const PACKAGE_NAME = '@omniharness/kernel';
/** 子路径导入正则（`@omniharness/kernel/<spec>`）。 */
const IMPORT_RE = new RegExp(`${PACKAGE_NAME}/([A-Za-z0-9_./-]+)`, 'g');

/** 基线形状。 */
interface Baseline {
  readonly version: number;
  readonly note: string;
  readonly specs: readonly string[];
}

/** 消费导入棘轮。 */
class ConsumerImportRatchet {
  /** 纯静态类：禁止实例化。 */
  private constructor() {}

  /**
   * 解析应用仓根：显式 `OMNI_APP_REPO` → 兄弟目录 `../omniharness-app`。
   *
   * @param kernelRoot 内核仓根。
   * @returns 应用仓根；找不到时 undefined。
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
   * 扫描应用源码里的内核导入（去重排序）。
   *
   * @param appRoot 应用仓根。
   * @returns 子路径 spec（不含包名前缀）。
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
   * 读取基线（缺失/坏形状 fail-closed）。
   *
   * @param kernelRoot 内核仓根。
   * @returns 基线。
   */
  private static readBaseline(kernelRoot: string): Baseline {
    const path = join(kernelRoot, BASELINE_PATH);
    if (!existsSync(path)) {
      throw new Error(`缺少 ${BASELINE_PATH}——运行 node scripts/consumerImportRatchet.ts --update 建立基线`);
    }
    const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (typeof raw !== 'object' || raw === null) throw new Error(`${BASELINE_PATH} 不是对象`);
    const record = raw as Record<string, unknown>;
    if (!Array.isArray(record['specs']) || record['specs'].some((spec) => typeof spec !== 'string')) {
      throw new Error(`${BASELINE_PATH} 缺 specs 字符串数组`);
    }
    return {
      version: typeof record['version'] === 'number' ? record['version'] : 1,
      note: typeof record['note'] === 'string' ? record['note'] : '',
      specs: record['specs'] as string[],
    };
  }

  /**
   * 写基线（排序、2 空格缩进、末尾换行）。
   *
   * @param kernelRoot 内核仓根。
   * @param specs 当前导入。
   * @returns 无返回值。
   */
  private static writeBaseline(kernelRoot: string, specs: readonly string[]): void {
    const baseline: Baseline = {
      version: 1,
      note: '应用仓对内核深路径的导入基线：只降不升。新增深路径必须先迁移到 curated 子路径，或在迁移 ADR 中显式说明后 --force 更新。',
      specs,
    };
    writeFileSync(join(kernelRoot, BASELINE_PATH), `${JSON.stringify(baseline, null, 2)}\n`, 'utf8');
  }

  /**
   * CLI 入口。
   *
   * @param argv 参数（`--update` / `--force` / 可选内核根）。
   * @returns 退出码（0 绿 / 1 红）。
   */
  public static run(argv: readonly string[]): number {
    const positional = argv.find((argument) => !argument.startsWith('--'));
    const kernelRoot = resolve(positional ?? '.');
    const update = argv.includes('--update');
    const force = argv.includes('--force');
    const appRoot = ConsumerImportRatchet.resolveAppRoot(kernelRoot);
    if (appRoot === undefined) {
      if (process.env['OMNI_APP_CONTRACT_REQUIRED'] === '1') {
        console.error('[consumer:check] 失败 —— 要求核对应用仓但未找到（OMNI_APP_REPO 或兄弟目录）');
        return 1;
      }
      console.log('[consumer:check] SKIP —— 未找到应用仓（OMNI_APP_REPO 或兄弟目录）');
      return 0;
    }

    try {
      const current = ConsumerImportRatchet.collectSpecs(appRoot);
      let baseline: Baseline;
      let bootstrapping = false;
      try {
        baseline = ConsumerImportRatchet.readBaseline(kernelRoot);
      } catch (error) {
        if (!update) throw error;
        baseline = { version: 1, note: '', specs: [] };
        bootstrapping = true;
      }
      const known = new Set(baseline.specs);
      const added = current.filter((spec) => !known.has(spec));
      const removed = baseline.specs.filter((spec) => !current.includes(spec));

      if (update) {
        if (added.length > 0 && !force && !bootstrapping) {
          console.error('[consumer:check] 基线上调被拒绝（新增深路径必须先迁移到 curated 子路径）：');
          for (const spec of added) console.error(`  + ${PACKAGE_NAME}/${spec}`);
          return 1;
        }
        if (added.length > 0 && force) {
          console.warn(`[consumer:check] 警告：--force 接受 ${String(added.length)} 条新增深路径`);
        }
        ConsumerImportRatchet.writeBaseline(kernelRoot, current);
        console.log(`[consumer:check] 基线已更新：${String(current.length)} 条深路径`);
        if (removed.length > 0) console.log(`  移除（迁移收益）：${String(removed.length)} 条`);
        return 0;
      }

      if (added.length > 0) {
        console.error('[consumer:check] 失败 —— 应用新增了未登记的内核深路径导入：');
        for (const spec of added) console.error(`  + ${PACKAGE_NAME}/${spec}`);
        console.error('  处置：改用 curated 子路径；确需新增深路径时先写迁移说明，再 --update --force。');
        return 1;
      }
      console.log(
        `[consumer:check] OK —— ${String(current.length)} 条深路径（基线 ${String(baseline.specs.length)}，` +
          `移除 ${String(removed.length)} 条待 --update 下调）`,
      );
      return 0;
    } catch (error) {
      console.error(`[consumer:check] 失败：${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }
  }
}

if (process.argv[1] !== undefined) {
  const entry = resolve(process.argv[1]);
  const self = resolve(fileURLToPath(import.meta.url));
  if (entry.toLowerCase() === self.toLowerCase()) {
    process.exit(ConsumerImportRatchet.run(process.argv.slice(2)));
  }
}
