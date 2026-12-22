import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import ts from 'typescript-legacy';
import { ENV } from '../src/contracts/ports/config/envName.ts';
import { ENUM_VALUES, STRING_FIELDS } from '../src/kernel/config/configFieldSpecs.ts';
import { CONFIG_FILE_GROUPS } from '../src/kernel/config/configFileCodec.ts';

type Row = readonly string[];
type Facts = { readonly tests: boolean; readonly reads: Set<string>; readonly literals: Set<string>; readonly members: Set<string>; readonly pairs: Map<string, string> };

const nameOf = (cell: string) => cell.replaceAll('`', '');
const links = (cell: string) => Array.from(cell.matchAll(/\(\.\.\/([\w./-]+)\)/gu), match => match[1]!);
const rows = (document: string, heading: string): Row[] => {
  const section = document.split(new RegExp('^#{2,3} ' + heading + '\\r?$', 'mu'))[1] ?? '';
  return section.split(/^## /mu)[0]!.split(/\r?\n/u)
    .filter(line => line.startsWith('| `') || line.startsWith('| ['))
    .map(line => line.split('|').slice(1, -1).map(cell => cell.trim()));
};

/** 对照接口、文件编解码、环境映射和默认数据逐行验证归属表。 */
export class ConfigOwnershipCheck {
  private readonly root: string;
  private readonly cache = new Map<string, Facts>();

  public constructor(root: string) {
    this.root = root;
  }

  public check(document = this.read('docs/CONFIG_OWNERSHIP.md'), environmentNames?: ReadonlySet<string>): string[] {
    const issues: string[] = [];
    const user = rows(document, '用户字段');
    const derived = rows(document, '派生字段');
    const file = rows(document, '文件配置');
    const groups = Object.entries(CONFIG_FILE_GROUPS).flatMap(([group, keys]) => keys.map(key => [key, group] as const));
    const mapping = new Map<string, string>(groups);
    const fields = (name: string) => this.facts('src/contracts/ports/config/' + name + '.ts').members;
    const keys = (list: Row[]) => list.map(row => nameOf(row[0]!));
    issues.push(...this.compare('用户', fields('attestConfig'), keys(user)));
    issues.push(...this.compare('派生', fields('resolvedConfig'), keys(derived)));
    issues.push(...this.compare('文件组', fields('fileConfig'), groups.map(([key]) => key)));
    issues.push(...this.compare('文件', fields('fileConfig'), keys([...user.filter(row => row[2] !== '—'), ...file])));
    for (const row of [...user, ...derived, ...file]) {
      const key = nameOf(row[0]!);
      if (row.length === 6 && nameOf(row[2]!) !== (mapping.get(key) ?? '—')) issues.push(key + ' 文件组不符');
      issues.push(...this.field(row));
    }
    issues.push(...this.environment(document, environmentNames), ...this.defaults(document), ...this.aliases(document));
    return issues;
  }

  private compare(label: string, expected: Iterable<string>, actual: string[]): string[] {
    const remaining = new Set(expected);
    const issues: string[] = [];
    for (const key of actual) if (!remaining.delete(key)) issues.push(label + ' 重复或未知 ' + key);
    return [...issues, ...Array.from(remaining, key => label + ' 缺少 ' + key)];
  }

  private field(row: Row): string[] {
    const key = nameOf(row[0]!);
    if (!/\S+ [ABCD]$/u.test(row[1] ?? '') || !row.at(-3)) return [key + ' 缺归属或来源'];
    if (key === 'crispr' && row.at(-2)?.includes('未定位到消费') && row.at(-1) === '—') return [];
    const issues: string[] = [];
    const consumers = links(row.at(-2)!);
    const tests = links(row.at(-1)!);
    // 宿主选择项由统一枚举表或文本表驱动，文件层没有逐字段读取语句。
    const fileOnly = consumers.includes('src/kernel/config/configFieldSpecs.ts') &&
      (Object.hasOwn(ENUM_VALUES, key) || STRING_FIELDS.has(key));
    if (consumers.some(path => !this.exists(path))) issues.push(key + ' 消费链接失效');
    if (!fileOnly && !consumers.some(path => path.startsWith('src/') && this.facts(path).reads.has(key))) {
      issues.push(key + ' 无对应读取');
    }
    if (!tests.some(path => path.startsWith('tests/') && path.endsWith('.test.ts') && this.exists(path) &&
        this.facts(path).tests)) {
      issues.push(key + ' 缺测试');
    }
    return issues;
  }

  private environment(document: string, sourceNames?: ReadonlySet<string>): string[] {
    const table = rows(document, '环境键与运行时开关');
    const names = new Map<string, string>(Object.entries(ENV).map(([key, name]) => [name, key]));
    const extra = rows(document, '代码中单独定义的名称');
    const registered = table.filter(row => names.has(nameOf(row[0]!)));
    const issues = this.compare('环境', names.keys(), registered.map(row => nameOf(row[0]!)));
    const documented = table.map(row => nameOf(row[0]!)).filter(name => name.startsWith('ATTESTKERN_'));
    if (sourceNames) {
      // 这两个常量是消息正文的版本前缀，不是进程环境键。
      const env = [...sourceNames].filter(key => key !== 'ATTESTKERN_COMPACTION_V1' && key !== 'ATTESTKERN_RETRIEVAL_V1');
      issues.push(...this.compare('固定环境名', env, documented));
    }
    const envMap = this.facts('src/kernel/config/configError/configErrorValues.ts').pairs;
    const mapped = Array.from(envMap, ([name, key]) => name + '=' + key);
    issues.push(...this.compare('环境映射', mapped, registered.filter(row => row.length === 4 && row[1]!.startsWith('`'))
      .map(row => nameOf(row[0]!) + '=' + nameOf(row[1]!))));
    for (const row of [...registered, ...extra]) {
      const key = nameOf(row[0]!);
      if (envMap.has(key)) continue;
      const field = row.length === 5 ? nameOf(row[1]!) : names.get(key) ?? key;
      const paths = links(row.join(' '));
      if (!paths.some(path => this.facts(path).reads.has(field) || this.facts(path).reads.has(key) || this.facts(path).literals.has(key))) {
        issues.push(key + ' 环境读取不符');
      }
    }
    const limits = JSON.parse(this.read('defaults/limits.json')) as Record<string, Record<string, {value: number; env?: string}>>;
    const expected = Object.entries(limits).flatMap(([section, entries]) => Object.entries(entries)
      .map(([key, entry]) => [section + '.' + key, entry.value, entry.env ?? '—'].join('=')));
    const actual = table.filter(row => !nameOf(row[0]!).startsWith('ATTESTKERN_'));
    issues.push(...this.compare('限额', expected, actual.map(row => [row[0], row[2], row[3]].map(cell => nameOf(cell!)).join('='))));
    return issues;
  }

  private defaults(document: string): string[] {
    const files = readdirSync(join(this.root, 'defaults'), { recursive: true, encoding: 'utf8' })
      .filter(name => name.endsWith('.json')).map(name => 'defaults/' + name.replaceAll('\\', '/'));
    const table = rows(document, '默认文件');
    const issues = this.compare('默认文件', files, table.map(row => links(row[0]!)[0] ?? ''));
    for (const row of table) {
      const path = links(row[0]!)[0] ?? '';
      if (!row[1] || !row[3]) issues.push(path + ' 缺归属或用途');
      if (['defaults/conformance-baseline.template.json', 'defaults/injection-snapshot.json',
        'defaults/skills/harness-core.json'].includes(path) && row[2] === '—') continue;
      if (!links(row[2]!).some(reader => {
        const { literals } = this.facts(reader);
        return literals.has(basename(path)) || literals.has(path.slice('defaults/'.length, -5));
      })) {
        issues.push(path + ' 缺默认文件读取');
      }
    }
    return issues;
  }

  private aliases(document: string): string[] {
    const table = rows(document, '旧键兼容');
    const pairs = table.flatMap(row => nameOf(row[1]!).split('、').map(name => name + '=' + nameOf(row[0]!)));
    return this.compare('别名', Array.from(this.facts('src/kernel/config/configKeyAliases.ts').pairs, pair => pair.join('=')), pairs);
  }

  private exists(path: string): boolean {
    return !path.includes('..') && existsSync(join(this.root, path));
  }

  private read(path: string): string {
    return readFileSync(join(this.root, path), 'utf8');
  }

  private facts(path: string): Facts {
    const cached = this.cache.get(path);
    if (cached) return cached;
    let tests = false;
    const pairs = new Map<string, string>();
    const reads = new Set<string>();
    const literals = new Set<string>();
    const members = new Set<string>();
    const source = ts.createSourceFile(path, this.exists(path) ? this.read(path) : '', ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && /^(test|it|describe)(\.|$)/u.test(node.expression.getText(source))) tests = true;
      if (ts.isPropertyAssignment(node) && ts.isStringLiteral(node.initializer)) {
        if (ts.isComputedPropertyName(node.name) && ts.isPropertyAccessExpression(node.name.expression)) {
          const name = node.name.expression.name.text as keyof typeof ENV;
          if (ENV[name]) pairs.set(ENV[name], node.initializer.text);
        } else if (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) pairs.set(node.name.text, node.initializer.text);
      }
      if (ts.isPropertySignature(node) && ts.isInterfaceDeclaration(node.parent) &&
          node.parent.name.text.toLowerCase() === basename(path, '.ts').toLowerCase()) members.add(node.name.getText(source));
      if (ts.isPropertyAccessExpression(node)) reads.add(node.name.text);
      if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) reads.add((node.propertyName ?? node.name).getText(source));
      if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) reads.add(node.argumentExpression.text);
      if (ts.isStringLiteralLike(node)) {
        literals.add(node.text);
        if (node.text.endsWith('.json')) literals.add(basename(node.text));
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    const facts = { reads, literals, members, pairs, tests };
    this.cache.set(path, facts);
    return facts;
  }
}
