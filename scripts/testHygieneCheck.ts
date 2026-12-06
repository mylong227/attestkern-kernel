/**
 * 测试反模式门禁（CR F-17）：零断言用例 / 裸 skip 的机检。
 *
 * 只做**可判定**的两件事：
 * 1. `test(...)` / `it(...)` 块内没有任何断言（`assert.*` 或 `expect(`）；
 * 2. `test.skip` / `it.skip` / `skipIf(` 的裸跳过（不是条件平台豁免时应有注释说明并 allowlist）。
 *
 * 用法：`node scripts/testHygieneCheck.ts [--update]`；有命中时退出码 1，`--update` 只报告不失败。
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/** 单条命中。 */
interface HygieneFinding {
  readonly file: string;
  readonly line: number;
  readonly kind: 'zero-assertion' | 'naked-skip' | 'undocumented-skip';
  readonly title: string;
}

/** 扫描器。 */
export class TestHygieneCheck {
  /** 纯静态类：禁止实例化。 */
  private constructor() {}

  private static readonly TEST_START = /^\s*(?:test|it)(?:\.each\([^)]*\))?\s*\(/u;
  private static readonly ASSERTION = /\bassert\.\w+\(|\bexpect\(|\bassert\w+\(/u;
  private static readonly NAKED_SKIP = /^\s*(?:test|it)\.skip\s*\(/u;
  private static readonly SKIP_IF = /skipIf\s*\(/u;

  /** 扫描根目录。 */
  public static scan(root: string, limit = 40): HygieneFinding[] {
    const findings: HygieneFinding[] = [];
    for (const file of TestHygieneCheck.testFiles(root)) {
      const text = readFileSync(file, 'utf8');
      const rel = relative(root, file).replace(/\\/gu, '/');
      findings.push(...TestHygieneCheck.scanFile(rel, text));
    }
    return findings.slice(0, limit);
  }

  /** 列测试文件（跳过 node_modules / .tmp / coverage）。 */
  private static testFiles(dir: string): string[] {
    const out: string[] = [];
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name === '.git' || name === 'coverage') continue;
      const path = join(dir, name);
      const stat = statSync(path);
      if (stat.isDirectory()) out.push(...TestHygieneCheck.testFiles(path));
      else if (/\.(?:test|stress)\.(?:ts|mjs)$/u.test(name) || /\.stress\.ts$/u.test(name)) out.push(path);
    }
    return out;
  }

  /** 扫描单文件。 */
  private static scanFile(file: string, text: string): HygieneFinding[] {
    const lines = text.split(/\r?\n/u);
    const findings: HygieneFinding[] = [];
    let index = 0;
    while (index < lines.length) {
      const line = lines[index] ?? '';
      if (TestHygieneCheck.SKIP_IF.test(line)) {
        const above = lines[index - 1] ?? '';
        if (!line.includes('hygiene-ok') && !above.includes('//') && !above.includes('hygiene-ok')) {
          findings.push({ file, line: index + 1, kind: 'undocumented-skip', title: line.trim().slice(0, 80) });
        }
      }
      if (TestHygieneCheck.NAKED_SKIP.test(line)) {
        findings.push({ file, line: index + 1, kind: 'naked-skip', title: line.trim().slice(0, 80) });
      }
      if (line.includes('hygiene-ok')) {
        index += 1;
        continue;
      }
      if (!TestHygieneCheck.TEST_START.test(line)) {
        index += 1;
        continue;
      }
      const title = /['"`]((?:[^'"`]|\\.)*)['"`]/u.exec(line)?.[1] ?? line.trim().slice(0, 60);
      const block = TestHygieneCheck.blockAt(lines, index);
      if (!block.text.includes('hygiene-ok') && !TestHygieneCheck.ASSERTION.test(block.text)) {
        findings.push({ file, line: index + 1, kind: 'zero-assertion', title });
      }
      index = block.next;
    }
    return findings;
  }

  /** 取从 start 行起的平衡花括号块（找不到右括号时吃到文件尾）。 */
  private static blockAt(lines: readonly string[], start: number): { readonly text: string; readonly next: number } {
    let depth = 0;
    let seen = false;
    const parts: string[] = [];
    for (let index = start; index < lines.length; index += 1) {
      const line = lines[index] ?? '';
      parts.push(line);
      for (const ch of line) {
        if (ch === '{') {
          depth += 1;
          seen = true;
        } else if (ch === '}') {
          depth -= 1;
        }
      }
      if (seen && depth <= 0) return { text: parts.join('\n'), next: index + 1 };
    }
    return { text: parts.join('\n'), next: lines.length };
  }

  /** 入口：输出并返回退出码。 */
  public static run(root: string): number {
    const findings = TestHygieneCheck.scan(root);
    for (const finding of findings) {
      process.stdout.write(`${finding.file}:${String(finding.line)} [${finding.kind}] ${finding.title}\n`);
    }
    process.stdout.write(`[test:hygiene] 命中 ${String(findings.length)} 处（上限 ${String(40)} 展示）\n`);
    return findings.length === 0 ? 0 : 1;
  }
}

process.exitCode = TestHygieneCheck.run(join(process.cwd(), 'tests'));
