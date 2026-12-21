#!/usr/bin/env node
/** 逐条核对覆盖率豁免。--update 只迁移已复核的目标，不推测理由或创建豁免。 */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const categories = ['platform', 'private-constructor', 'defensive-unreachable', 'port-injection', 'io-boundary'] as const;
const directive = /\/\*\s*v8 ignore\b.*?\*\//gu;

interface Site {
  readonly file: string;
  readonly line: number;
  readonly directive: string;
  readonly target: string;
}

interface Review extends Site {
  readonly owner: string;
  readonly category: typeof categories[number];
  readonly evidence: string;
  readonly removeWhen: string;
}

const key = (site: Site): string => site.file + ':' + String(site.line);
const binding = (site: Site): string => JSON.stringify([site.file, site.directive, site.target]);
const present = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;

export class V8IgnoreIndex {
  private readonly root: string;
  private readonly indexPath: string;

  public constructor(root: string) {
    this.root = root;
    this.indexPath = join(root, 'defaults', 'v8-ignore-index.json');
  }

  public unindexedCount(): number {
    return this.review(false).errors.length;
  }

  public run(update: boolean): number {
    const { entries, errors } = this.review(update);
    if (errors.length) {
      process.stderr.write(errors.slice(0, 20).join('\n') + '\n');
      return 1;
    }
    if (update) writeFileSync(this.indexPath, JSON.stringify(entries, null, 2) + '\n');
    process.stdout.write('[v8-ignore:index] OK ' + String(entries.length) + ' entries\n');
    return 0;
  }

  private review(update: boolean): { entries: Review[]; errors: string[] } {
    const errors: string[] = [];
    const entries: Review[] = [];
    const sites = this.scan(errors);
    const accepted = this.load(errors);
    const byLocation = new Map(accepted.map((row) => [key(row), row]));
    if (byLocation.size !== accepted.length) errors.push('索引中存在重复位置');
    for (const site of sites) {
      const exact = byLocation.get(key(site));
      const matches = exact && binding(exact) === binding(site)
        ? [exact]
        : update ? accepted.filter((row) => binding(row) === binding(site) && byLocation.has(key(row))) : [];
      const review = matches.length === 1 ? matches[0] : undefined;
      if (!review) {
        errors.push(key(site) + ' 缺少唯一复核记录，或豁免范围及代码发生变化');
        continue;
      }
      byLocation.delete(key(review));
      entries.push({ ...review, line: site.line });
    }
    if (!update) for (const stale of byLocation.keys()) errors.push(stale + ' 索引已过期');
    return { entries, errors };
  }

  private load(errors: string[]): Review[] {
    let data: unknown;
    try {
      data = JSON.parse(readFileSync(this.indexPath, 'utf8'));
    } catch {
      errors.push('无法读取覆盖率豁免索引');
      return [];
    }
    if (!Array.isArray(data)) {
      errors.push('覆盖率豁免索引必须为数组');
      return [];
    }
    const reviews: Review[] = [];
    for (const item of data as unknown[]) {
      const row = item as Partial<Review> | null;
      if (!row || !present(row.file) || !Number.isSafeInteger(row.line) || (row.line ?? 0) < 1 ||
          !present(row.directive) || !present(row.target) || row.owner !== posix.dirname(row.file) ||
          !row.category || !categories.includes(row.category) || !present(row.evidence) ||
          row.evidence.includes('tests/**') || !present(row.removeWhen)) {
        errors.push('复核记录无效 ' + String(row?.file) + ':' + String(row?.line));
        continue;
      }
      reviews.push(row as Review);
    }
    return reviews;
  }

  private scan(errors: string[]): Site[] {
    const sites: Site[] = [];
    const visit = (dir: string): void => {
      for (const item of readdirSync(join(this.root, dir), { withFileTypes: true })) {
        const file = dir + '/' + item.name;
        if (item.isDirectory()) visit(file);
        else if (item.isFile() && file.endsWith('.ts')) this.collect(file, sites, errors);
      }
    };
    if (existsSync(join(this.root, 'src'))) visit('src');
    else errors.push('缺少源码目录');
    return sites.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  }

  private collect(file: string, sites: Site[], errors: string[]): void {
    const text = readFileSync(join(this.root, file), 'utf8');
    if (!text.includes('v8 ignore')) return;
    const lines = text.split(/\r?\n/u);
    let start: number | undefined;
    for (const [index, line] of lines.entries()) {
      const marks = line.match(directive);
      if (!marks) continue;
      const mark = marks[0]!;
      const location = file + ':' + String(index + 1);
      if (marks.length !== 1 || line.trim() !== mark) errors.push(location + ' 指令须独占一行');
      if (mark.includes('ignore start')) {
        if (start !== undefined) errors.push(location + ' 区间嵌套');
        start = index;
      } else if (mark.includes('ignore stop')) {
        if (start === undefined) {
          errors.push(location + ' 缺少起始标记');
          continue;
        }
        const target = lines.slice(start + 1, index).join('\n').trim();
        sites.push({ file, line: start + 1, directive: lines[start]!.trim(), target });
        sites.push({ file, line: index + 1, directive: mark, target });
        start = undefined;
      } else {
        const next = /ignore next(?: (\d+))?(?: -- .*)? \*\/$/u.exec(mark);
        const count = Number(next?.[1] ?? 1);
        if (!next || start !== undefined || count < 1 || index + count >= lines.length) {
          errors.push(location + ' 无效的覆盖范围');
        }
        let end = index + count + 1;
        // 部分旧指令与构造器之间有说明行，绑定时不能只记录注释。
        while (end < lines.length && lines.slice(index + 1, end).every((part) => /^\s*(?:\/\/.*)?$/u.test(part))) end += 1;
        const target = lines.slice(index + 1, end).join('\n').trim();
        sites.push({ file, line: index + 1, directive: mark, target });
      }
    }
    if (start !== undefined) errors.push(file + ' 缺少结束标记');
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = new V8IgnoreIndex(process.cwd()).run(process.argv[2] === '--update');
}
