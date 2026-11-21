/**
 * 文档计数门禁：README + BOUNDARY 的「<n> 文件 / <m> 用例」与 BOUNDARY 的层行数必须可证伪。
 *
 * 为什么需要（2026-11-08 审计 P2）：README 写 147/765、CHANGELOG 写 152/778、真实 156/786——
 * 三处数字互相矛盾且没有机检，文档的「测试规模」承诺变成随缘文学。本门禁把文档的
 * 声明当**可证伪断言**：文件数必须**精确**等于 `tests/**\/*.test.ts` 数量；用例数必须
 * **不少于**这些文件里 `test(` / `it(` 的声明行数。
 *
 * 为什么用例只是下界：`it.each` / `test.each` 在命中行只算一条声明，但 vitest 运行时会展开成
 * 多条用例（本仓实测 942 条声明 → 953 个用例）。静态扫描无法复现展开数，因此把声明的
 * 用例数当**下界**校验：写少了（如仍是旧的 786）即红，写「npm test 尾部实测值」（953）则通过。
 * 2026-11-10 增补上界（声明数 ×1.1 + 20）：旧判据只看下界，写「999999 用例」也能绿。
 * 文档正文应同时给出「数字以 npm test 尾部输出为准」的提示。
 *
 * 2026-11-14 扩面（M76 盘点账外项）：BOUNDARY 是随包发布的「边界事实」文档，却写死
 * 248 文件 / 1200 用例与三行层行数（contracts 10.5K / kernel 119K / protocols 11.5K），
 * 实际 339 / 1513→1524 与 12.4K / 136.8K / 12.4K——只查 README 等于给边界事实留了
 * 无门禁区。现在同一套口径同时校 BOUNDARY：测试声明 + 三行「行数（约）」都要对得上
 * （行数按 planCheck 同口径计数，允许 ±0.2K 的「约」）。
 *
 * fail-closed：README / BOUNDARY 缺失、没有任何计数声明、或 tests 目录缺失都算红——
 * 「读不到」不等于「一致」。
 *
 * 用法：`npm run doc:check`（`npm run verify` 在 `npm test` 之后调用）。
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SourceGraph } from './lib/sourceGraph.ts';

/** 用例声明行（与 planCheck m0-tests 同口径）。 */
const CASE_DECLARATION = /^\s*(?:it|test)(?:\.\w+)?\s*\(/gm;

/** 文档的计数声明：`156 文件 / 786 用例`（允许千分位与粗体）。 */
const CLAIM = /(\d[\d,]*)\s*文件\s*\/\s*(\d[\d,]*)\s*用例/g;

/** BOUNDARY 目录表的层行数行：`| \`src/kernel\` | 119K | …`。 */
const LAYER_ROW = /^\|\s*`(src\/(?:contracts|kernel|protocols))`\s*\|\s*([\d.]+)K\s*\|/gm;

/** 行数允许误差（K 行；「约」的语义边界，超过即视为陈旧）。 */
const LAYER_TOLERANCE_K = 0.2;

/** 必须出现在 BOUNDARY 目录表里的三层。 */
const REQUIRED_LAYERS = ['src/contracts', 'src/kernel', 'src/protocols'];

// ---------------------------------------------------------------------------
// 符号-文档对账（M123，RESEARCH-T #5）：活文档里的反引号标识符必须能在 src 找到——
// 「文档说 X 代码是 Y」从人工抽查变门禁。R21 前盘点实测 458 个标识符候选零误报口径；
// 白名单只收 env 变量名 / scripts 侧符号 / 外部标识 / 大写缩写词。
// ---------------------------------------------------------------------------

/** 参与符号对账的**活文档**（ROADMAP 与 PLAN、RESEARCH 两个系列是历史记录区，不扫——历史表述合法保留）。 */
const ACTIVE_DOCS = [
  'README.md',
  'docs/ARCHITECTURE.md',
  'docs/BOUNDARY.md',
  'docs/WIRING.md',
  'docs/RECEIPTS.md',
  'docs/STANDARDS.md',
  'docs/DELEGATION.md',
  'docs/EFFECTS.md',
  'docs/CTA.md',
  'docs/AAT.md',
  'docs/MATH.md',
  'docs/MCP-TASKS.md',
  'docs/MEMORY-GOVERNANCE.md',
  'docs/API.md',
  'docs/RELEASE.md',
];

/** 退役符号黑名单（出现即红）：拦 R20「旧入口名全链退役后活文档漏改」全类复发。
 * 豁免 `createOmniKernel.ts`（文件名的历史事实引用——WIRING lineBias 注记记录的是哪个 barrel 被收编）。 */
const RETIRED_NAMES = [/createOmniKernel(?!\.ts)/g];

/** 反引号 span 模式与 span 内标识符模式（剥围栏代码块后只取行内 code span）。 */
const INLINE_SPAN = /`[^`\n]*`/g;
/** 标识符 = 完整 token（前不接标识符字符、后不接小写/数字/下划线——camelCase 复合词中段不误报）。 */
const IDENTIFIER_IN_SPAN = /(?<![A-Za-z0-9_])[A-Z][A-Za-z0-9_]{3,}(?![a-z0-9_])/g;

/** 符号对账白名单：env 变量名 / scripts 侧符号 / 外部标识 / 大写缩写词（逐条复核过）。 */
const DOC_SYMBOL_WHITELIST = new Set([
  'AAT', 'AGUI', 'AGENTS', 'AG_UI', 'ANSWER', 'API_VERSION', 'ARCHITECTURE', 'ASCII', 'ASSERT',
  'BKDR', 'BM25', 'BOUNDARY', 'BUG', 'CHANGELOG', 'CLI', 'CONFIG', 'CPP', 'CPU', 'CR', 'CRLF',
  'CSP', 'CTA', 'DELTA', 'DPAPI', 'DPI', 'E2E', 'EOF', 'EPIPE', 'ENV', 'ESM', 'EIGEN', 'ERR',
  'FAIL', 'GIF', 'GZIP', 'HEX', 'HTTP', 'HTTPS', 'IETF', 'INFUSE', 'JSON', 'JSONL', 'JCS',
  'JWT', 'KB', 'LF', 'LLM', 'LRU', 'MATH', 'MAX', 'MCP', 'MEM', 'MIME', 'MIN', 'MSVC', 'NULL',
  'OAuth', 'OKHTTP', 'OMNIHARNESS', 'OMNI_CONTEXT_WINDOW', 'OMNI_LOG_LEVEL', 'OMNI_RERANK',
  'OMNI_REPO_MAP_TTL_MS', 'OMNI_SANDBOX_STRICT', 'OMNI_SERVE_TOKEN', 'OMNI_MODEL_REQUEST_TIMEOUT_MS',
  'OMNI_APP_REPO', 'OTEL', 'PATH', 'PDF', 'PNG', 'PR', 'RAG', 'RFC', 'RRF', 'SCITT', 'SDK',
  'SEON', 'SHA', 'SSE', 'SSRF', 'STDIN', 'STDOUT', 'TLDR', 'TLS', 'TODO', 'TS', 'TUI', 'UCB',
  'UCB1', 'UI', 'URL', 'UTF', 'UUID', 'WASM', 'WIMSE', 'XML', 'YAML', 'Zod', 'ZZZZ',
  // 历史记录区符号（迁移记录里「已删除」的如实记名——BOUNDARY §迁移记录 A2A 段）。
  'TaskHandler', 'A2aServerPort', 'A2aClientPort',
  // 跨仓契约 env / 外部标识（BOUNDARY 跨仓契约段——app 仓侧变量）。
  'OMNI_APP_ROOT', 'OMNI_CROSS_REPO_REQUIRED', 'OMNI_APP_CONTRACT_REQUIRED', 'APP_REPO_TOKEN',
  // 文档名 / npm 错误码（MEMORY-GOVERNANCE 引台账名 / RELEASE 引 npm publish 错误码）。
  'RESIDUAL', 'E404',
]);

/** WIRING 零入边处置表行：`| \`src/...\` | N |`（行数列允许 ±5 容差核对）。 */
const WIRING_ROW = /^\|\s*`(src\/[^`]+)`\s*\|\s*(\d+)\s*\|/gm;
/** WIRING 行数容差（行；文档行数声明与实测的「约」边界）。 */
const WIRING_ROW_TOLERANCE = 5;

// ---------------------------------------------------------------------------
// 文档事实门（R23，MCP-TASKS/STANDARDS/RELEASE 机检补强）：三份文档此前只有符号扫描
// 兜底（无专属事实门）——现把文档声明的**关键事实**逐一与代码/脚本对账。
// ---------------------------------------------------------------------------

/** 事实门清单：每份弱机检文档声明的事实锚（pattern 必须在 target 里命中）。 */
const DOC_FACT_AUDIT = [
  {
    doc: 'docs/RELEASE.md',
    /** 文档引用的 npm 脚本必须真实存在（发布流程的可执行性）。 */
    kind: 'package-scripts',
    patterns: ['npm run verify', 'npm run publish:check'],
  },
  {
    doc: 'docs/MCP-TASKS.md',
    /** 文档声明的端口契约必须在 src 存在（协议形状文档不悬空）。 */
    kind: 'src-anchor',
    patterns: ['McpTaskPort'],
  },
  {
    doc: 'docs/STANDARDS.md',
    /** 文档声明「子集实现」的标准，其实现锚必须在 src 存在。 */
    kind: 'src-anchor',
    patterns: ['AatExporter', 'AnchorPort', 'PolicySnapshot', 'McpStatelessClient'],
  },
];

export class DocCountsCheck {
  /** 纯静态类：禁止实例化。 */
  constructor() {
    throw new Error('DocCountsCheck 是纯静态类，禁止实例化');
  }

  /**
   * 统计测试文件与用例声明数。
   *
   * @param {string} root 项目根（含 `tests/`）。
   * @returns {{files: number, cases: number, paths: string[]}} 实测计数。
   */
  static countTests(root) {
    const testsDir = join(root, 'tests');
    if (!existsSync(testsDir)) {
      throw new Error(`缺少 tests/ 目录：${testsDir}`);
    }
    const paths = SourceGraph.walkSources(testsDir, {
      extensions: ['.test.ts'],
      skipDeclarationFiles: true,
      sorted: true,
    });
    let cases = 0;
    for (const path of paths) {
      const text = readFileSync(path, 'utf8');
      cases += (text.match(CASE_DECLARATION) ?? []).length;
    }
    return { files: paths.length, cases, paths: paths.map((path) => relative(root, path).split('\\').join('/')) };
  }

  /**
   * 解析文档中的计数声明。
   *
   * @param {string} text 文档全文。
   * @returns {{files: number, cases: number, raw: string}[]} 声明列表（按出现顺序）。
   */
  static parseClaims(text) {
    const claims = [];
    for (const match of text.matchAll(CLAIM)) {
      claims.push({
        files: Number.parseInt(match[1].replaceAll(',', ''), 10),
        cases: Number.parseInt(match[2].replaceAll(',', ''), 10),
        raw: match[0],
      });
    }
    return claims;
  }

  /**
   * 解析 BOUNDARY 目录表的层行数声明。
   *
   * @param {string} text BOUNDARY 全文。
   * @returns {{layer: string, thousandLines: number, raw: string}[]} 层行数行。
   */
  static parseLayerRows(text) {
    const rows = [];
    for (const match of text.matchAll(LAYER_ROW)) {
      rows.push({ layer: match[1], thousandLines: Number.parseFloat(match[2]), raw: match[0].trim() });
    }
    return rows;
  }

  /**
   * 实测三层源码行数（口径与 `plan:check` 的 m4-source-lines / ARCHITECTURE 依赖图快照一致：
   * `split('\n').length`，即文件末尾换行也计入一行——全仓历史数字都按此口径，不另立新标准）。
   *
   * @param {string} root 项目根。
   * @returns {Record<string, number>} 层 → 行数；目录缺失记 0（夹具场景）。
   */
  static countLayerLines(root) {
    /** @type {Record<string, number>} */
    const out = {};
    for (const layer of REQUIRED_LAYERS) {
      const dir = join(root, layer);
      if (!existsSync(dir)) {
        out[layer] = 0;
        continue;
      }
      let lines = 0;
      for (const path of SourceGraph.walkSources(dir, {
        extensions: ['.ts'],
        skipDeclarationFiles: false,
        sorted: true,
      })) {
        lines += DocCountsCheck.physicalLines(readFileSync(path, 'utf8'));
      }
      out[layer] = lines;
    }
    return out;
  }

  /**
   * 文本的行数（`split('\n').length`，与既有全仓口径一致）。
   *
   * @param {string} text 文件全文。
   * @returns {number} 行数。
   */
  static physicalLines(text) {
    return text.split('\n').length;
  }

  /**
   * 校验一份文档里的全部计数声明。
   *
   * @param {string} where 文档名（错误信息定位）。
   * @param {readonly {files: number, cases: number, raw: string}[]} claims 声明列表。
   * @param {{files: number, cases: number}} actual 实测计数。
   * @returns {string[]} 问题列表（空 = 通过）。
   */
  static problemsOfClaims(where, claims, actual) {
    const problems = [];
    for (const claim of claims) {
      if (claim.files !== actual.files) {
        problems.push(
          `${where} 声称「${claim.raw}」：文件数应为 ${String(actual.files)}（实测 ${String(actual.files)} 个 *.test.ts）`,
        );
        continue;
      }
      if (claim.cases < actual.cases) {
        problems.push(
          `${where} 声称「${claim.raw}」：用例数不得少于声明数 ${String(actual.cases)}` +
            '（it.each 展开后以 `npm test` 尾部为准），当前数字已过期',
        );
      } else if (claim.cases > Math.ceil(actual.cases * 1.1) + 20) {
        problems.push(
          `${where} 声称「${claim.raw}」：用例数明显高于实测声明数 ${String(actual.cases)}` +
            '（只允许 it.each 展开的少量余量），疑似虚报',
        );
      }
    }
    return problems;
  }

  /**
   * 符号-文档对账（M123）：活文档反引号标识符逐一要求 src 提及 + 退役名黑名单。
   *
   * 围栏代码块先剥离（示例代码里 import 路径/包名不参与对账）；行内 span 提取
   * `[A-Z][A-Za-z0-9_]{3,}` 标识符，白名单外逐一在 src 全文里找。
   *
   * @param {string} root 项目根。
   * @returns {string[]} 问题列表（空 = 通过）。
   */
  static auditSymbols(root) {
    const problems = [];
    const srcDir = join(root, 'src');
    if (!existsSync(srcDir)) return problems;
    const srcBlob = [...SourceGraph.walkSources(srcDir, {
      extensions: ['.ts'],
      skipDeclarationFiles: false,
      sorted: true,
    })].map((path) => readFileSync(path, 'utf8')).join('\n');
    for (const doc of ACTIVE_DOCS) {
      const docPath = join(root, doc);
      if (!existsSync(docPath)) {
        // review-r22 P3-8：活文档缺失改 fail-closed（此前静默跳过 = 删文档静默缩对账 scope）。
        problems.push(`${doc} 缺失（ACTIVE_DOCS 活文档清单内的文件不得删除）`);
        continue;
      }
      const text = readFileSync(docPath, 'utf8');
      for (const retired of RETIRED_NAMES) {
        if ((text.match(retired) ?? []).length > 0) {
          problems.push(`${doc} 出现退役符号「${String(retired)}」（RETIRED_NAMES 黑名单）——旧入口名全链退役后活文档漏改`);
        }
      }
      const withoutFences = text.replace(/```[\s\S]*?```/g, '');
      const identifiers = new Set<string>();
      for (const span of withoutFences.match(INLINE_SPAN) ?? []) {
        for (const identifier of span.match(IDENTIFIER_IN_SPAN) ?? []) identifiers.add(identifier);
      }
      for (const identifier of identifiers) {
        if (DOC_SYMBOL_WHITELIST.has(identifier)) continue;
        if (!srcBlob.includes(identifier)) {
          problems.push(`${doc} 引用符号「${identifier}」在 src 零命中（幽灵符号——改真名、删除或进 DOC_SYMBOL_WHITELIST）`);
        }
      }
    }
    return problems;
  }

  /**
   * WIRING 零入边处置表行数核对（M123）：行数列 ±5 容差（防「路径在、数字过期」）。
   * @param {string} root 项目根。
   * @returns {string[]} 问题列表（空 = 通过）。
   */
  static auditWiringRows(root) {
    const problems = [];
    const wiringPath = join(root, 'docs', 'WIRING.md');
    if (!existsSync(wiringPath)) return problems;
    const text = readFileSync(wiringPath, 'utf8');
    for (const match of text.matchAll(WIRING_ROW)) {
      const declared = Number.parseInt(match[2], 10);
      const sourcePath = join(root, match[1]);
      if (!existsSync(sourcePath)) continue;
      const actual = DocCountsCheck.physicalLines(readFileSync(sourcePath, 'utf8'));
      if (Math.abs(actual - declared) > WIRING_ROW_TOLERANCE) {
        problems.push(
          `docs/WIRING.md 处置表 \`${match[1]}\` 声称 ${String(declared)} 行：实测 ${String(actual)} 行` +
            `（允许 ±${String(WIRING_ROW_TOLERANCE)}）`,
        );
      }
    }
    return problems;
  }

  /**
   * 对账 README + BOUNDARY 声明与实测计数。
   *
   * @param {string} root 项目根。
   * @returns {{ok: boolean, actual: {files: number, cases: number}, claims: object[], problems: string[]}} 结果。
   */
  static evaluate(root) {
    const actual = DocCountsCheck.countTests(root);
    const problems = [];
    const readmePath = join(root, 'README.md');
    let claims = [];
    if (!existsSync(readmePath)) {
      problems.push(`缺少 README.md：无法核对「${String(actual.files)} 文件 / ${String(actual.cases)} 用例」`);
    } else {
      claims = DocCountsCheck.parseClaims(readFileSync(readmePath, 'utf8'));
      if (claims.length === 0) {
        problems.push(
          `README.md 未声明「<n> 文件 / <m> 用例」：实测 ${String(actual.files)} 文件 / ${String(actual.cases)} 用例，无声明即无法对账`,
        );
      } else {
        problems.push(...DocCountsCheck.problemsOfClaims('README.md', claims, actual));
      }
    }

    const boundaryPath = join(root, 'docs', 'BOUNDARY.md');
    if (!existsSync(boundaryPath)) {
      problems.push('缺少 docs/BOUNDARY.md：边界事实文档缺失，无法核对测试/行数声明（fail-closed）');
    } else {
      const boundaryText = readFileSync(boundaryPath, 'utf8');
      const boundaryClaims = DocCountsCheck.parseClaims(boundaryText);
      if (boundaryClaims.length === 0) {
        problems.push(
          `docs/BOUNDARY.md 未声明「<n> 文件 / <m> 用例」：实测 ${String(actual.files)} 文件 / ${String(actual.cases)} 用例，无声明即无法对账`,
        );
      } else {
        problems.push(...DocCountsCheck.problemsOfClaims('docs/BOUNDARY.md', boundaryClaims, actual));
      }
      const rows = DocCountsCheck.parseLayerRows(boundaryText);
      const layers = new Set(rows.map((row) => row.layer));
      for (const layer of REQUIRED_LAYERS) {
        if (!layers.has(layer)) {
          problems.push(`docs/BOUNDARY.md 缺少 \`${layer}\` 的「行数（约）」行（三行必须齐全）`);
        }
      }
      const actualLines = DocCountsCheck.countLayerLines(root);
      for (const row of rows) {
        const actualK = (actualLines[row.layer] ?? 0) / 1000;
        if (Math.abs(actualK - row.thousandLines) > LAYER_TOLERANCE_K) {
          problems.push(
            `docs/BOUNDARY.md 声称 \`${row.layer}\` 约 ${String(row.thousandLines)}K 行：实测 ${actualK.toFixed(1)}K` +
              `（允许 ±${String(LAYER_TOLERANCE_K)}K）`,
          );
        }
      }
    }

    // M123 符号-文档对账 + WIRING 行数容差（「文档说 X 代码是 Y」从抽查变门禁）。
    problems.push(...DocCountsCheck.auditSymbols(root));
    problems.push(...DocCountsCheck.auditWiringRows(root));
    // R23 文档事实门：弱机检文档（MCP-TASKS/STANDARDS/RELEASE）声明的事实与代码/脚本对账。
    problems.push(...DocCountsCheck.auditDocFacts(root));

    return { ok: problems.length === 0, actual, claims, problems };
  }

  /**
   * 文档事实门（R23）：弱机检文档声明的关键事实逐一与目标对账。
   *
   * `package-scripts`：文档引用的 `npm run X` 必须在 package.json scripts 里真实存在；
   * `src-anchor`：文档声明的实现锚（端口/类/诚实标记）必须在 src 里找到。
   * @param {string} root 项目根。
   * @returns {string[]} 问题列表（空 = 通过）。
   */
  static auditDocFacts(root) {
    const problems = [];
    const srcDir = join(root, 'src');
    const srcBlob = existsSync(srcDir)
      ? [...SourceGraph.walkSources(srcDir, { extensions: ['.ts'], skipDeclarationFiles: false, sorted: true })]
          .map((path) => readFileSync(path, 'utf8'))
          .join('\n')
      : '';
    const pkgPath = join(root, 'package.json');
    const scripts = existsSync(pkgPath) ? (JSON.parse(readFileSync(pkgPath, 'utf8')).scripts ?? {}) : {};
    for (const fact of DOC_FACT_AUDIT) {
      const docPath = join(root, fact.doc);
      if (!existsSync(docPath)) {
        // 与 auditSymbols 同口径：清单内文档缺失即红（不静默缩 scope）。
        problems.push(`${fact.doc} 缺失（文档事实门清单内的文件不得删除）`);
        continue;
      }
      const text = readFileSync(docPath, 'utf8');
      for (const pattern of fact.patterns) {
        if (fact.kind === 'package-scripts') {
          const scriptName = pattern.replace('npm run ', '');
          if (!text.includes(pattern)) {
            problems.push(`${fact.doc} 未引用事实锚「${pattern}」（文档内容与事实门清单漂移——更新文档或清单）`);
          } else if (scripts[scriptName] === undefined) {
            problems.push(`${fact.doc} 引用的脚本「${pattern}」在 package.json 不存在（发布流程可执行性破坏）`);
          }
        } else if (!text.includes(pattern)) {
          problems.push(`${fact.doc} 未引用事实锚「${pattern}」（文档内容与事实门清单漂移——更新文档或清单）`);
        } else if (!srcBlob.includes(pattern)) {
          problems.push(`${fact.doc} 声明的实现锚「${pattern}」在 src 零命中（协议/标准文档悬空）`);
        }
      }
    }
    return problems;
  }

  /**
   * CLI 入口。
   *
   * @param {readonly string[]} argv 参数（不含 node 与脚本路径；第一个非 `--` 参数为根）。
   * @returns {number} 退出码（0 绿 / 1 红）。
   */
  static run(argv) {
    const positional = argv.find((argument) => !argument.startsWith('--'));
    const root = resolve(positional ?? '.');
    let result;
    try {
      result = DocCountsCheck.evaluate(root);
    } catch (error) {
      console.error(`[doc:check] 失败 —— ${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }
    if (!result.ok) {
      console.error('[doc:check] 失败 —— 文档计数与实测不符：');
      for (const problem of result.problems) console.error(`  - ${problem}`);
      return 1;
    }
    console.log(
      `[doc:check] OK —— README + BOUNDARY 计数与实测一致：${String(result.actual.files)} 文件 / ${String(result.actual.cases)} 用例声明`,
    );
    return 0;
  }

  /**
   * 判断本模块是否被 `node scripts/docCountsCheck.ts` 直接执行。
   *
   * @returns {boolean} 直接执行返回 true；被 import 返回 false。
   */
  static isMain() {
    if (process.argv[1] === undefined) return false;
    return resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
  }
}

if (DocCountsCheck.isMain()) {
  process.exit(DocCountsCheck.run(process.argv.slice(2)));
}
