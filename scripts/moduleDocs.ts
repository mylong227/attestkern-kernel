import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { MutationGate } from '../src/kernel/eval/statistics/mutationGate.ts';
import { SourceGraph } from './lib/sourceGraph.ts';

type PackageEntries = Readonly<Record<string, string | { readonly default: string }>>;

/** 按包名、源码路径和构建路径归并同一入口，一个文件对每个入口只计一次。 */
class ConsumerCounts {
  private readonly entryByPath = new Map<string, string>();

  public constructor(entries: PackageEntries) {
    for (const [key, value] of Object.entries(entries)) {
      const target = typeof value === 'string' ? value : value.default;
      const suffix = key.slice(1);
      this.entryByPath.set('@attestkern/kernel' + suffix, key);
      this.entryByPath.set(resolve(target), key);
      if (target.startsWith('./dist/')) {
        this.entryByPath.set(resolve(target.replace('./dist/', './src/').replace(/\.js$/u, '.ts')), key);
      }
    }
  }

  public count(folder: string): Map<string, number> {
    const counts = new Map<string, number>();
    const files = SourceGraph.walkSources(folder, {
      extensions: folder === 'examples' ? ['.mjs', '.ts'] : ['.test.ts'],
      skipDirectories: ['node_modules', 'dist'],
    });
    for (const file of files) {
      const used = new Set<string>();
      for (const specifier of SourceGraph.importSpecifiers(readFileSync(file, 'utf8'))) {
        const path = specifier.startsWith('.') ? resolve(dirname(file), specifier) : specifier;
        const key = this.entryByPath.get(path);
        if (key) used.add(key);
      }
      for (const key of used) counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }
}

/** ADR-001 管理逻辑边界。运行时安装清单只列已经迁移的贡献，不能据它推断模块总数。 */
class ModuleDocs {
  private readonly folder = join('docs', 'modules');
  private readonly errors: string[] = [];

  public run(update: boolean): number {
    const adr = this.read('docs/adr/ADR-001-module-map-and-core-isolation.md');
    const declaration = adr.split('<!-- module-list -->\n')[1]?.split('\n')[0];
    const modules = Array.from((declaration ?? '').matchAll(/`([a-z-]+)`/gu), (match) => match[1]!);
    const pages = readdirSync(this.folder).filter((file) => file.endsWith('.md') && file !== 'README.md');
    if (!modules.length || new Set(modules).size !== modules.length ||
        pages.length !== modules.length || modules.some((id) => !pages.includes(id + '.md'))) {
      this.errors.push('模块页与 ADR-001 的逻辑模块清单不一致');
    }
    const manifest = JSON.parse(this.read('package.json')) as { exports: PackageEntries };
    const rows = modules.map((id) => this.guide(id, manifest.exports));
    const target = join(this.folder, 'README.md');
    const output = this.render(rows, manifest.exports);
    if (this.errors.length === 0 && update) writeFileSync(target, output);
    if (!existsSync(target) || this.read(target) !== output) {
      this.errors.push('模块索引过期，请运行 npm run docs:modules');
    }
    if (this.errors.length > 0) {
      process.stderr.write(this.errors.join('\n') + '\n');
      return 1;
    }
    process.stdout.write('[docs:modules] OK ' + String(rows.length) + ' 个模块\n');
    return 0;
  }

  private read(file: string): string {
    return readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
  }

  private guide(id: string, entries: PackageEntries): string {
    const path = join(this.folder, id + '.md');
    if (!existsSync(path)) return '';
    const page = this.read(path);
    const sections = page.split(/^## /mu).slice(1);
    const headings = ['责任', '不变量', '入口', '配置', '测试'];
    for (const name of headings) {
      const parts = sections.filter((section) => section.startsWith(name + '\n'));
      if (parts.length !== 1 || !parts[0]!.slice(name.length).trim()) this.errors.push(path + ' 缺少唯一非空章节 ' + name);
    }
    const tests = /^npm test -- (.+)$/mu.exec(page)?.[1]?.trim().split(/\s+/u) ?? [];
    if (!tests.length || tests.some((test) => !/^tests\/[\w./-]+\.test\.ts$/u.test(test) || !existsSync(test))) {
      this.errors.push(path + ' 缺少可运行的测试文件清单');
    }
    for (const [, source] of page.matchAll(/`(src\/[^`]+\.ts)`/gu)) {
      if (!existsSync(source!)) this.errors.push(path + ' 未找到源码 ' + source);
    }
    for (const [, suffix] of page.matchAll(/`@attestkern\/kernel(\/[^`]+)?`/gu)) {
      if (!Object.hasOwn(entries, '.' + (suffix ?? ''))) this.errors.push(path + ' 未公开的包路径 ' + suffix);
    }
    const title = page.split('\n')[0]!.replace(/^# /u, '');
    return '| [' + title + '](' + id + '.md) | ' + tests.map((test) => '`' + test.split('/').at(-1) + '`').join('、') + ' |';
  }

  private usage(entries: PackageEntries): string[] {
    const usage = new ConsumerCounts(entries);
    const counts = ['examples', 'tests/integration', 'tests/contract'].map((folder) => usage.count(folder));
    return Object.keys(entries).map((key) => {
      const label = key === '.' ? '顶层' : '`' + key.slice(1) + '`';
      return '| ' + label + ' | ' + counts.map((group) => String(group.get(key) ?? 0)).join(' | ') + ' |';
    });
  }

  private render(rows: readonly string[], entries: PackageEntries): string {
    const golden = JSON.parse(this.read('scripts/api-golden.json')) as Record<string, {
      exports: Record<string, string>;
      declarations: Record<string, readonly string[]>;
    }>;
    const entrySignatures = Object.values(golden);
    const symbols = Object.keys(entrySignatures[0]!.exports).length;
    const entrySymbols = entrySignatures.reduce((total, entry) => total + Object.keys(entry.exports).length, 0);
    const entryDeclarations = entrySignatures.reduce(
      (total, entry) => total + Object.keys(entry.declarations).length,
      0,
    );
    const ignores = JSON.parse(this.read('defaults/v8-ignore-index.json')) as readonly object[];
    const sites = MutationGate.SITES;
    const domains = new Set(sites.map((site) => site.invariant.split(':')[0]));
    return [
      '# 模块手册', '',
      '由 `npm run docs:modules` 生成。请编辑各模块页，在仓库根目录运行 `npm run build` 后执行页内测试。', '',
      '按 [ADR-001](../adr/ADR-001-module-map-and-core-isolation.md) 划分 ' + String(rows.length) +
        ' 个逻辑模块。模块名用于说明责任边界。宿主导入路径见 [API](../API.md)。', '',
      '| 模块 | 对应测试 |', '| --- | --- |', ...rows, '',
      '## 仓内入口引用', '',
      '按直接导入的文件去重，包含类型导入。未计入运行时拼接路径、测试夹具与仓外应用。零引用不能作为删除入口的依据。', '',
      '| 入口 | 示例 | 集成测试 | 契约测试 |', '| --- | ---: | ---: | ---: |', ...this.usage(entries), '',
      '## 可复核清单', '',
      '- `package.json` 声明 ' + String(Object.keys(entries).length) + ' 个导出键，含包元数据。' +
        '顶层签名快照锁定 ' + String(symbols) + ' 个符号；全部 ' + String(entrySignatures.length) +
        ' 个显式源码入口共记录 ' + String(entrySymbols) + ' 个导出符号与 ' +
        String(entryDeclarations) + ' 条声明。运行 `npm run api:check` 核验。',
      '- `npm run mutation:gate` 在 ' + String(domains.size) + ' 个关键域运行 ' + String(sites.length) + ' 个变异。',
      '- `defaults/v8-ignore-index.json` 登记 ' + String(ignores.length) +
        ' 条指令，起止标记分别计数。运行 `npm run drift:check` 核对源码和索引。', '',
      '参考[架构](../ARCHITECTURE.md)、[运维](../OPERATIONS.md)、[发布](../RELEASE.md)和[覆盖率决策](../adr/ADR-008-coverage-evidence.md)。', '',
    ].join('\n');
  }
}

process.exitCode = new ModuleDocs().run(process.argv[2] === '--update');
