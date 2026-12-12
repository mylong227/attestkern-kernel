export type { FindingSeverity } from "./packStaticScanner/findingSeverity.ts";
export type { PackCapability } from "./packStaticScanner/packCapability.ts";
export type { PackFinding } from "./packStaticScanner/packFinding.ts";
export type { PackScanReport } from "./packStaticScanner/packScanReport.ts";

import type { PackFinding } from "./packStaticScanner/packFinding.ts";
import type { PackScanReport } from "./packStaticScanner/packScanReport.ts";
import type { ScanRule } from "./packStaticScanner/scanRule.ts";

/** 规则表（唯一出处；新增一条即多一条判据）。 */
const RULES: readonly ScanRule[] = [
  // 起进程：能跑任意命令 ⇒ 与"安装一个技能包"的授权范围完全不同级。
  {
    capability: 'process',
    severity: 'high',
    pattern: /\b(child_process|execSync|spawnSync|execFileSync|\bspawn\s*\(|\bexec\s*\()/,
    reason: `起进程 / 执行外部命令（可绕过一切包内约束）`,
    stringOk: true,
  },
  // 写文件：包能改工作区就是"数据面"风险。
  // 2026-12-12 CR（R4/p05-3）：写侧名单此前只有 writeFile/appendFile/rm/unlink/mkdir/rename，
  // `createWriteStream` / `open` / `write` / `copyFile` / `cp` / `truncate` / `symlink` / `chmod`
  // 这些**同一能力的另一个 API 名**全部假阴性 ⇒ 写盘包可评 A。规则按「动词 + Sync/流式变体」列全。
  {
    capability: 'fs-write',
    severity: 'high',
    pattern:
      /\b(?:writeFile|appendFile|createWriteStream|copyFile|open|write|cp|rm|truncate|symlink|chmod|chown|rmdir|unlink|mkdir|rename)(?:Sync)?\s*\(/,
    reason: `写 / 删 / 改文件系统`,
    stringOk: false,
  },
  // 出网：数据外流与 SSRF 面。
  {
    capability: 'network',
    severity: 'high',
    pattern: /\b(fetch\s*\(|https?\.request|https?\.get|net\.connect|WebSocket\s*\()/,
    reason: `网络出站（数据外流 / SSRF 面）`,
    stringOk: false,
  },
  // 动态求值：静态扫描对它天然无力，故一旦出现就是"不能评为 A"的硬信号。
  {
    capability: 'eval',
    severity: 'critical',
    pattern: /\b(eval\s*\(|new\s+Function\s*\()/,
    reason: `动态求值：静态扫描不可覆盖其行为（可构造任意代码）`,
    stringOk: false,
  },
  // 读环境变量：凭据泄露面。
  {
    capability: 'env',
    severity: 'medium',
    pattern: /\bprocess\.env\b/,
    reason: `读取环境变量（可能触及凭据）`,
    stringOk: false,
  },
  // 包外绝对路径：越过"包内自包含"的边界。
  // 模式**不能要求前置引号**：字符串遮蔽会把引号抹成空格，故用"行首或非词字符 + /"来定位。
  {
    capability: 'abs-path',
    severity: 'medium',
    pattern: /(?:^|[^\w])\/(?:etc|root|home|var|usr)\//,
    reason: `引用包外系统绝对路径（越过自包含边界）`,
    stringOk: true,
  },
  // 原生扩展：二进制不在词法扫描与沙箱 JS 语义的覆盖范围内。
  // 同样不能依赖引号（字符串遮蔽会抹掉引号）：用 `.node` 词边界定位。
  {
    capability: 'native-addon',
    severity: 'critical',
    pattern: /\.node\b|node-gyp|binding\.gyp/,
    reason: `原生扩展：二进制行为不受本仓扫描与沙箱约束`,
    stringOk: true,
  },
];

/** 参与扫描的扩展名（其余文件只统计不解析内容）。 */
const SCANNABLE = /\.(js|mjs|cjs|ts|mts|cts|json|sh|ps1|py)$/i;

/** 技能包静态扫描器。 */
export class PackStaticScanner {
  private constructor() {}

  /**
   * 扫描一组"包内文件"。
   * @param files 包内文件（相对路径 → 文本内容）
   * @returns 扫描结论
   */
  public static scan(files: ReadonlyMap<string, string>): PackScanReport {
    const findings: PackFinding[] = [];
    let scannedFiles = 0;
    for (const [file, text] of files) {
      // 文件名本身也是证据：`binding.gyp` / `*.node` 的存在就说明包内含原生扩展，
      // 而其**行为**不在词法扫描与沙箱 JS 语义的覆盖范围内（与文件内容是否可扫描无关）。
      if (/(^|\/)binding\.gyp$|\.node$/i.test(file)) {
        findings.push({
          capability: 'native-addon',
          severity: 'critical',
          file,
          line: 1,
          reason: `包内含原生扩展文件（二进制行为不受本仓扫描与沙箱约束）`,
          snippet: file,
        });
      }
      if (!SCANNABLE.test(file)) continue;
      scannedFiles += 1;
      findings.push(...PackStaticScanner.scanOne(file, text));
    }
    findings.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
    const capabilities = [...new Set(findings.map((f) => f.capability))].sort();
    return {
      scannedFiles,
      findings,
      capabilities,
      hasCritical: findings.some((f) => f.severity === 'critical'),
    };
  }

  /**
   * 扫描单个文件。
   * @param file 包内相对路径
   * @param text 文件内容
   * @returns 发现列表（按行号升序）
   */
  private static scanOne(file: string, text: string): readonly PackFinding[] {
    const analysis = PackStaticScanner.analyze(text);
    const found: PackFinding[] = [];
    for (const rule of RULES) {
      for (const line of analysis) {
        const match = rule.pattern.exec(line.noComments);
        if (match === null) continue;
        // 字符串内的命中：只有 `stringOk` 的规则才算证据（其余属"提及"，算误报）。
        if (
          !rule.stringOk &&
          PackStaticScanner.insideString(line.spans, match.index, match[0].length)
        ) {
          continue;
        }
        found.push({
          capability: rule.capability,
          severity: rule.severity,
          file,
          line: line.number,
          reason: rule.reason,
          snippet: line.original.trim().slice(0, 120),
        });
      }
    }
    return found;
  }

  /**
   * 逐行分析：给出**去注释**文本、原文、以及字符串区间（列位与原文一致）。
   * @param text 原文
   * @returns 行分析结果
   */
  private static analyze(text: string): readonly {
    readonly number: number;
    readonly original: string;
    readonly noComments: string;
    readonly spans: readonly (readonly [number, number])[];
  }[] {
    const lines = text.split('\n');
    const result: {
      readonly number: number;
      readonly original: string;
      readonly noComments: string;
      readonly spans: readonly (readonly [number, number])[];
    }[] = [];
    let inBlock = false;
    for (let index = 0; index < lines.length; index += 1) {
      const original = lines[index] ?? '';
      const chars = [...original];
      const spans: (readonly [number, number])[] = [];
      let quote: string | undefined;
      let spanStart = -1;
      for (let i = 0; i < chars.length; i += 1) {
        const char = chars[i] ?? '';
        const next = chars[i + 1] ?? '';
        if (inBlock) {
          chars[i] = ' ';
          if (char === '*' && next === '/') {
            chars[i + 1] = ' ';
            i += 1;
            inBlock = false;
          }
          continue;
        }
        if (quote !== undefined) {
          if (char === '\\') {
            chars[i] = ' ';
            if (next !== '') chars[i + 1] = ' ';
            i += 1;
            continue;
          }
          if (char === quote) {
            chars[i] = ' ';
            spans.push([spanStart, i]);
            quote = undefined;
            continue;
          }
          continue; // 字符串内容原样保留（供 stringOk 规则匹配）。
        }
        if (char === '/' && next === '/') {
          for (let j = i; j < chars.length; j += 1) chars[j] = ' ';
          break;
        }
        if (char === '/' && next === '*') {
          chars[i] = ' ';
          chars[i + 1] = ' ';
          i += 1;
          inBlock = true;
          continue;
        }
        if (char === '"' || char === "'" || char === '`') {
          quote = char;
          chars[i] = ' ';
          spanStart = i;
        }
      }
      if (quote !== undefined) spans.push([spanStart, chars.length - 1]);
      result.push({ number: index + 1, original, noComments: chars.join(''), spans });
    }
    return result;
  }

  /**
   * 判断某次命中是否落在字符串区间内。
   * @param spans 该行的字符串区间（闭区间）
   * @param start 命中起点
   * @param length 命中长度
   * @returns 是否完全落在某个字符串内
   */
  private static insideString(
    spans: readonly (readonly [number, number])[],
    start: number,
    length: number,
  ): boolean {
    const end = start + length - 1;
    return spans.some(([from, to]) => start >= from && end <= to);
  }
}
