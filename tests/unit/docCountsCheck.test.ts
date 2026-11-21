/**
 * `DocCountsCheck` 的判据（2026-11-08 审计 P2）：README 的「<n> 文件 / <m> 用例」必须可证伪。
 *
 * 真实仓里 README 的旧数（147/765、156/786）与 CHANGELOG（152/778）长期互相矛盾；本判据
 * 用临时 fixture 证明：声明正确 ⇒ 绿，声明漂移 ⇒ 红并点名实测数，README 无声明 ⇒ 红。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';

import { GateScriptLoader } from './gateScriptLoader.ts';

const REPO = fileURLToPath(new URL('../..', import.meta.url));

interface EvaluateResult {
  ok: boolean;
  actual: { files: number; cases: number };
  claims: readonly { files: number; cases: number; raw: string }[];
  problems: string[];
}

interface DocCountsCheckLike {
  countTests(root: string): { files: number; cases: number };
  parseClaims(text: string): { files: number; cases: number; raw: string }[];
  evaluate(root: string): EvaluateResult;
}

const loadGate = async (): Promise<DocCountsCheckLike> => {
  const module = await GateScriptLoader.load<{ DocCountsCheck: DocCountsCheckLike }>(
    REPO,
    'scripts/docCountsCheck.mjs',
  );
  return module.DocCountsCheck;
};

/** 夹具的 BOUNDARY 缺省内容：测试声明与三行层行数（夹具无 src，故三层都是 0.0K）。 */
const BOUNDARY_OK =
  '| 测试 | ✅ 2 文件 / 3 用例全绿 | `npm test` |\n' +
  '| `src/contracts` | 0.0K | 契约 |\n' +
  '| `src/kernel` | 0.0K | 内核 |\n' +
  '| `src/protocols` | 0.0K | 协议 |\n';

/** 夹具：2 个 .test.ts / 3 条 test( 或 it( 声明。 */
const fixture = (readme: string, boundary: string | null = BOUNDARY_OK): string => {
  const root = mkdtempSync(join(tmpdir(), 'omni-doc-counts-'));
  mkdirSync(join(root, 'tests', 'unit'), { recursive: true });
  writeFileSync(
    join(root, 'tests', 'unit', 'a.test.ts'),
    "test('a', () => {});\nit('b', () => {});\n",
  );
  writeFileSync(join(root, 'tests', 'unit', 'b.test.ts'), "test('c', () => {});\n");
  writeFileSync(join(root, 'README.md'), readme);
  if (boundary !== null) {
    mkdirSync(join(root, 'docs'), { recursive: true });
    writeFileSync(join(root, 'docs', 'BOUNDARY.md'), boundary);
    // R23 文档事实门：事实门清单内的三份活文档进入 fail-closed——夹具必须提供
    // （内容含事实锚：RELEASE 引用 npm 脚本 / MCP-TASKS 声明 McpTaskPort / STANDARDS 声明实现锚）。
    writeFileSync(
      join(root, 'docs', 'RELEASE.md'),
      '发布：`npm run verify` → `npm run publish:check`。\n',
    );
    writeFileSync(join(root, 'docs', 'MCP-TASKS.md'), '任务执行由宿主 `McpTaskPort` 负责。\n');
    writeFileSync(
      join(root, 'docs', 'STANDARDS.md'),
      'AAT 子集实现见 `AatExporter`；SCITT 留 `AnchorPort`；规则快照 `PolicySnapshot`；客户端 `McpStatelessClient`。\n',
    );
    // auditSymbols fail-closed：ACTIVE_DOCS 其余 10 份也必须存在（空桩 = 无符号 span，合法）。
    for (const stub of [
      'ARCHITECTURE.md', 'WIRING.md', 'RECEIPTS.md', 'DELEGATION.md', 'EFFECTS.md',
      'CTA.md', 'AAT.md', 'MATH.md', 'MEMORY-GOVERNANCE.md', 'API.md',
    ]) {
      writeFileSync(join(root, 'docs', stub), '# stub\n');
    }
    // 事实锚的宿主：package.json scripts + src 实现（事实门对账目标）。
    writeFileSync(
      join(root, 'package.json'),
      JSON.stringify({ scripts: { verify: 'node verify.mjs', 'publish:check': 'node pc.mjs' } }),
    );
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(
      join(root, 'src', 'anchor.ts'),
      'export class McpTaskPort {}\nexport class AatExporter {}\nexport class AnchorPort {}\nexport class PolicySnapshot {}\nexport class McpStatelessClient {}\n',
    );
  }
  return root;
};

test('DocCountsCheck：文件数 + 用例声明数静态计数', async () => {
  const gate = await loadGate();
  const root = fixture('docs\n');
  try {
    const actual = gate.countTests(root);
    assert.equal(actual.files, 2);
    assert.equal(actual.cases, 3);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('DocCountsCheck：README 声明一致 ⇒ 绿；文件数漂移 / 用例数低于声明数 ⇒ 红', async () => {
  const gate = await loadGate();
  const correct = fixture('`npm test` 当前 **2 文件 / 3 用例**。\n');
  try {
    const result = gate.evaluate(correct);
    assert.equal(result.ok, true, `应通过：${result.problems.join(' / ')}`);
    assert.deepEqual(result.claims.map((claim) => [claim.files, claim.cases]), [[2, 3]]);
  } finally {
    rmSync(correct, { recursive: true, force: true });
  }

  // 用例数是下界：it.each 会把一条声明展开成多条，README 写实测值（更大）必须通过。
  const expanded = fixture('`npm test` 当前 **2 文件 / 4 用例**。\n');
  try {
    const result = gate.evaluate(expanded);
    assert.equal(result.ok, true, '用例数高于声明数（.each 展开）应通过');
  } finally {
    rmSync(expanded, { recursive: true, force: true });
  }

  const stale = fixture('`npm test` 当前 **1 文件 / 3 用例**。\n');
  try {
    const result = gate.evaluate(stale);
    assert.equal(result.ok, false);
    assert.ok(result.problems.some((problem) => problem.includes('文件数应为 2')));
  } finally {
    rmSync(stale, { recursive: true, force: true });
  }

  const tooLow = fixture('`npm test` 当前 **2 文件 / 2 用例**。\n');
  try {
    const result = gate.evaluate(tooLow);
    assert.equal(result.ok, false, '用例数少于声明数必须红');
    assert.ok(result.problems.some((problem) => problem.includes('不得少于声明数 3')));
  } finally {
    rmSync(tooLow, { recursive: true, force: true });
  }

  const overclaim = fixture('`npm test` 当前 **2 文件 / 999999 用例**。\n');
  try {
    const result = gate.evaluate(overclaim);
    assert.equal(result.ok, false, '用例数明显高于实测必须红（上界判据）');
    assert.ok(result.problems.some((problem) => problem.includes('疑似虚报')));
  } finally {
    rmSync(overclaim, { recursive: true, force: true });
  }

  const silent = fixture('没有计数声明。\n');
  try {
    const result = gate.evaluate(silent);
    assert.equal(result.ok, false, '无声明也必须红（fail-closed）');
  } finally {
    rmSync(silent, { recursive: true, force: true });
  }
});

test('DocCountsCheck：BOUNDARY 的测试计数与三行层行数同样可证伪', async () => {
  const gate = await loadGate();
  const readme = '`npm test` 当前 **2 文件 / 3 用例**。\n';

  // 测试计数漂移：BOUNDARY 写 1 文件（实际 2）⇒ 红且点名文档。
  const staleTest = fixture(readme, BOUNDARY_OK.replace('2 文件 / 3 用例', '1 文件 / 3 用例'));
  try {
    const result = gate.evaluate(staleTest);
    assert.equal(result.ok, false);
    assert.ok(result.problems.some((problem) => problem.includes('docs/BOUNDARY.md')));
  } finally {
    rmSync(staleTest, { recursive: true, force: true });
  }

  // 层行数漂移：声明 9.9K，夹具实际 0.0K ⇒ 红。
  const staleLines = fixture(readme, BOUNDARY_OK.replace('| `src/kernel` | 0.0K | 内核 |', '| `src/kernel` | 9.9K | 内核 |'));
  try {
    const result = gate.evaluate(staleLines);
    assert.equal(result.ok, false);
    assert.ok(result.problems.some((problem) => problem.includes('实测 0.0K')));
  } finally {
    rmSync(staleLines, { recursive: true, force: true });
  }

  // 缺行：三层必须齐全（删一行即红，防止「删掉数字绕过门禁」）。
  const missingRow = fixture(readme, BOUNDARY_OK.replace('| `src/protocols` | 0.0K | 协议 |\n', ''));
  try {
    const result = gate.evaluate(missingRow);
    assert.equal(result.ok, false);
    assert.ok(result.problems.some((problem) => problem.includes('缺少 `src/protocols`')));
  } finally {
    rmSync(missingRow, { recursive: true, force: true });
  }

  // 整个 BOUNDARY 缺失：fail-closed（「读不到」不等于「一致」）。
  const noBoundary = fixture(readme, null);
  try {
    const result = gate.evaluate(noBoundary);
    assert.equal(result.ok, false);
    assert.ok(result.problems.some((problem) => problem.includes('缺少 docs/BOUNDARY.md')));
  } finally {
    rmSync(noBoundary, { recursive: true, force: true });
  }
});

