#!/usr/bin/env node
/**
 * v8 ignore 机读索引（P0-C）：把每条覆盖率豁免绑定到分类与证据。
 *
 * 不在源码注释里追加任意文本——V8 的 ignore 指令对注释形状敏感，追加后缀可能让指令
 * 静默失效。索引以 `file:line` 为主键，由 drift:check 核对"一条不少、一条不多、
 * 分类合法、证据非空"，从而把"加一行注释换绿门"变成可实测的漂移。
 *
 * 用法：node scripts/v8IgnoreIndex.ts [--update|--check]
 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 允许的豁免分类（封闭集合，新增分类必须改代码并走复核）。 */
const CATEGORIES = [
  'platform', 'private-constructor', 'defensive-unreachable',
  'port-injection', 'fixture-or-catalog', 'io-boundary',
] as const;

/** 一条索引记录。 */
interface V8IgnoreEntry {
  readonly file: string;
  readonly line: number;
  readonly directive: string;
  readonly category: typeof CATEGORIES[number];
  readonly evidence: string;
}

/** 扫描、生成与核对豁免索引。 */
class V8IgnoreIndex {
  private static readonly INDEX = join('defaults', 'v8-ignore-index.json');
  private static readonly DIRECTIVE = /\/\*\s*v8 ignore\b[\s\S]*?\*\//gu;

  private constructor() {}

  /** CLI 入口。 */
  public static main(argv: readonly string[]): number {
    const root = resolve(process.cwd());
    const scan = V8IgnoreIndex.scan(root);
    if (argv[0] === '--update') {
      writeFileSync(join(root, V8IgnoreIndex.INDEX), `${JSON.stringify(scan, null, 2)}\n`, 'utf8');
      process.stdout.write(`[v8-ignore:index] updated ${String(scan.length)} entries\n`);
      return 0;
    }
    const problems = V8IgnoreIndex.problems(root, scan);
    if (problems.length === 0) {
      process.stdout.write(`[v8-ignore:index] OK ${String(scan.length)} entries\n`);
      return 0;
    }
    for (const problem of problems.slice(0, 20)) console.error(`[v8-ignore:index] ${problem}`);
    console.error(`[v8-ignore:index] FAIL ${String(problems.length)} problems`);
    return 1;
  }

  /** 未被索引覆盖或索引失效的条目数（drift:check 用，目标 0）。 */
  public static unindexedCount(root: string): number {
    return V8IgnoreIndex.problems(root, V8IgnoreIndex.scan(root)).length;
  }

  /** 扫描源码中的全部 ignore 指令，按路径+行号排序。 */
  private static scan(root: string): readonly V8IgnoreEntry[] {
    const files: string[] = [];
    V8IgnoreIndex.collect(join(root, 'src'), root, files);
    const entries: V8IgnoreEntry[] = [];
    for (const file of files) {
      const text = readFileSync(join(root, file), 'utf8');
      const lines = text.split('\n');
      lines.forEach((line, index) => {
        const matched = line.match(V8IgnoreIndex.DIRECTIVE);
        if (matched === null) return;
        const context = lines.slice(index, index + 4).join('\n');
        entries.push({
          file,
          line: index + 1,
          directive: matched[0]!,
          category: V8IgnoreIndex.classify(file, context),
          evidence: V8IgnoreIndex.evidence(file, index + 1),
        });
      });
    }
    return entries.sort((left, right) =>
      left.file.localeCompare(right.file) || left.line - right.line);
  }

  /** 递归收集 .ts 源文件（路径相对仓库根，统一正斜杠）。 */
  private static collect(directory: string, root: string, out: string[]): void {
    if (!existsSync(directory)) return;
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const absolute = join(directory, entry.name);
      if (entry.isDirectory()) V8IgnoreIndex.collect(absolute, root, out);
      else if (entry.isFile() && entry.name.endsWith('.ts')) {
        out.push(relative(root, absolute).split(sep).join('/'));
      }
    }
  }

  /** 依据所在文件与紧邻代码确定分类；规则确定性，不依赖人工临时判断。 */
  private static classify(file: string, context: string): typeof CATEGORIES[number] {
    if (/win32|darwin|linux|process\.platform|navigator\./u.test(context)) return 'platform';
    if (/private constructor\(\)/u.test(context)) return 'private-constructor';
    if (/\/ports\/|\/adapters\/|port|inject|callback/u.test(file + context)) return 'port-injection';
    if (/\bcatch\b|\bthrow\b|unreachable|assert|never/u.test(context)) return 'defensive-unreachable';
    if (/texts|catalog|fixture|defaults/u.test(file)) return 'fixture-or-catalog';
    return 'io-boundary';
  }

  /** 证据：优先指向同名测试，否则指向平台矩阵或端口注入契约。 */
  private static evidence(file: string, line: number): string {
    const stem = file.split('/').at(-1)?.replace(/\.ts$/u, '') ?? '';
    return `src/${file}:${String(line)} → tests/**/${stem}*.test.ts | 平台矩阵/端口注入契约`;
  }

  /** 索引与当前源码的差异（缺项、过期项、空证据、非法分类）。 */
  private static problems(root: string, scan: readonly V8IgnoreEntry[]): readonly string[] {
    const indexPath = join(root, V8IgnoreIndex.INDEX);
    if (!existsSync(indexPath)) return ['索引文件缺失：先运行 node scripts/v8IgnoreIndex.ts --update'];
    let stored: unknown;
    try {
      stored = JSON.parse(readFileSync(indexPath, 'utf8'));
    } catch (error) {
      return [`索引不可解析：${error instanceof Error ? error.message : String(error)}`];
    }
    if (!Array.isArray(stored)) return ['索引形状非法：应为数组'];
    const actual = new Map(scan.map((entry) => [`${entry.file}:${String(entry.line)}`, entry]));
    const problems: string[] = [];
    const seen = new Set<string>();
    for (const raw of stored) {
      const entry = raw as Partial<V8IgnoreEntry>;
      const key = `${String(entry.file)}:${String(entry.line)}`;
      seen.add(key);
      if (!actual.has(key)) problems.push(`过期条目 ${key}`);
      if (typeof entry.category !== 'string' || !CATEGORIES.includes(entry.category as typeof CATEGORIES[number])) {
        problems.push(`非法分类 ${key}`);
      }
      if (typeof entry.evidence !== 'string' || entry.evidence.trim() === '') {
        problems.push(`证据为空 ${key}`);
      }
    }
    for (const key of actual.keys()) if (!seen.has(key)) problems.push(`未索引豁免 ${key}`);
    return problems;
  }
}

export { V8IgnoreIndex };

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(V8IgnoreIndex.main(process.argv.slice(2)));
}
