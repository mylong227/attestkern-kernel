/**
 * 四个 AST 漂移指标的判据：`envSites` / `bareReads` / `bareThrows` / `sourceText`。
 *
 * 每个用例都在临时目录里放「故意违规」的最小源码树，然后调用真实的 measure 方法
 * （不是只测正则）：违规必须被扫出来，且预算 0 时 `problemsOf` 必须报红。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, test } from 'vitest';

import { GateScriptLoader } from './gateScriptLoader.ts';

const REPO = fileURLToPath(new URL('../..', import.meta.url));

/** 预算条目最小面。 */
interface BudgetEntry {
  readonly max: number;
  readonly note: string;
}

/** 预算文件最小面。 */
interface Budget {
  readonly version: number;
  readonly updatedAt: string;
  readonly metrics: Readonly<Record<string, BudgetEntry>>;
}

/** 实测量最小面。 */
interface Row {
  readonly id: string;
  readonly actual: number;
}

/** 门禁模块最小面。 */
interface ConvergenceModule {
  readonly ConvergenceCheck: {
    envSitesOf(root: string): number;
    bareReadsOf(root: string): number;
    bareThrowsOf(root: string): number;
    sourceTextTestsOf(root: string): number;
    problemsOf(rows: readonly Row[], budget: Budget): string[];
  };
}

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** 建一个临时项目根。 */
const fixtureRoot = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-convergence-ast-'));
  roots.push(root);
  return root;
};

/** 写文件（自动建父目录）。 */
const write = (root: string, relativePath: string, content: string): void => {
  const file = join(root, relativePath);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
};

/** 载入门禁类。 */
const load = async (): Promise<ConvergenceModule['ConvergenceCheck']> => {
  const module = await GateScriptLoader.load<ConvergenceModule>(REPO, 'scripts/convergenceCheck.ts');
  return module.ConvergenceCheck;
};

/** 预算 0 的「红」判据。 */
const problemOf = (
  check: ConvergenceModule['ConvergenceCheck'],
  id: string,
  actual: number,
): readonly string[] =>
  check.problemsOf([{ id, actual }], {
    version: 1,
    updatedAt: '2026-12-11',
    metrics: { [id]: { max: 0, note: '' } },
  });

test('envSites：AST 识别 process.env / process[env] / node:process 的 env 导入，并计入唯一合法入口自身', async () => {
  const root = fixtureRoot();
  write(
    root,
    'src/readsEnv.ts',
    [
      "import { env } from 'node:process';",
      "import { env as importedEnv } from 'node:process';",
      'export const one = process.env.ATTESTKERN_ONE;',
      "export const two = process.env['ATTESTKERN_TWO'];",
      "export const three = process['env'].ATTESTKERN_THREE;",
      'export const four = env.ATTESTKERN_FOUR;',
      "export const five = env['ATTESTKERN_FIVE'];",
      'export const six = importedEnv.ATTESTKERN_SIX;',
      "export const text = 'process.env.IN_A_STRING';",
      '// process.env.IN_A_COMMENT',
    ].join('\n'),
  );
  write(
    root,
    'src/kernel/config/kernelEnv.ts',
    'export const SOURCE = process.env;\nexport const REGISTRY = process.env.ATTESTKERN_REGISTRY;\n',
  );
  const check = await load();
  const actual = check.envSitesOf(root);
  // 6 处业务读取 + kernelEnv.ts 自身 2 处（唯一合法入口也计入，指标语义是「直读点总数」）。
  assert.equal(actual, 8, '注释与字符串不计入；kernelEnv.ts 作为唯一合法入口计入');
  assert.equal(problemOf(check, 'config.envSites', actual).length, 1);
});

test('bareReads：AST 识别 runtime.config 的属性/可选链/括号/非空断言/下标/解构', async () => {
  const root = fixtureRoot();
  write(
    root,
    'src/bareRuntime.ts',
    [
      'export const alpha = runtime.config.alpha;',
      'export const beta = runtime?.config?.beta;',
      'export const gamma = (runtime).config.gamma;',
      "export const delta = runtime['config'].delta;",
      'export const epsilon = runtime!.config.epsilon;',
      'const { config } = runtime;',
      'export const zeta = this.runtime.config.zeta;',
      'export const eta = options.runtime.config.eta;',
    ].join('\n'),
  );
  const check = await load();
  const actual = check.bareReadsOf(root);
  assert.equal(actual, 6, 'this./options. 为根的不是裸 runtime.config，不应计入');
  assert.equal(problemOf(check, 'config.bareReads', actual).length, 1);
});

test('bareThrows：AST 只计 throw new Error（含多行），不计 AttestError/TypeError/未抛出', async () => {
  const root = fixtureRoot();
  write(
    root,
    'src/bareThrow.ts',
    [
      "export const one = () => { throw new Error('one'); };",
      'export const two = () => {',
      '  throw new Error(',
      "    'two',",
      '  );',
      '};',
      "export const three = () => { throw new AttestError(ErrorCode.X, 'three'); };",
      "export const four = () => { throw new TypeError('four'); };",
      "export const five = new Error('not thrown');",
      "const text = 'throw new Error(\"string\")';",
      '// throw new Error("comment")',
    ].join('\n'),
  );
  const check = await load();
  const actual = check.bareThrowsOf(root);
  assert.equal(actual, 2);
  assert.equal(problemOf(check, 'errors.bareThrows', actual).length, 1);
});

test('sourceText：AST 抓字面量/模板/join/resolve/别名读 src 或 scripts，不误伤其它路径', async () => {
  const root = fixtureRoot();
  write(
    root,
    'tests/literal.test.ts',
    "import { readFileSync } from 'node:fs';\nreadFileSync('src/index.ts', 'utf8');\n",
  );
  write(
    root,
    'tests/joined.test.ts',
    [
      "import { readFileSync } from 'node:fs';",
      "import { join } from 'node:path';",
      "readFileSync(join(process.cwd(), 'src', 'index.ts'), 'utf8');",
    ].join('\n'),
  );
  write(
    root,
    'tests/scriptsPath.test.ts',
    [
      "import { readFile } from 'node:fs/promises';",
      "import { resolve } from 'node:path';",
      "const REPO = 'C:/repo';",
      "await readFile(resolve(REPO, 'scripts', 'x.ts'), 'utf8');",
    ].join('\n'),
  );
  write(
    root,
    'tests/alias.test.ts',
    [
      "import { readFileSync as slurp } from 'node:fs';",
      "import { join } from 'node:path';",
      "slurp(join('src', 'a.ts'), 'utf8');",
    ].join('\n'),
  );
  write(
    root,
    'tests/template.test.ts',
    [
      "import { readFileSync } from 'node:fs';",
      'const root = process.cwd();',
      'readFileSync(`${root}/src/x.ts`, "utf8");',
    ].join('\n'),
  );
  write(
    root,
    'tests/notSource.test.ts',
    [
      "import { readFileSync } from 'node:fs';",
      "import { join } from 'node:path';",
      "const REPO = 'C:/repo';",
      "readFileSync(join(REPO, 'package.json'), 'utf8');",
    ].join('\n'),
  );
  write(
    root,
    'tests/writeOnly.test.ts',
    "import { writeFileSync } from 'node:fs';\nwriteFileSync('src/x.ts', 'x');\n",
  );
  const check = await load();
  const actual = check.sourceTextTestsOf(root);
  assert.equal(actual, 5, 'literal/join/template/resolve/alias 五个文件必须命中');
  assert.equal(problemOf(check, 'tests.sourceText', actual).length, 1);
});
