/**
 * 门禁变异判据（m4-gate-bypass，2026-11-04）：盘点查实四个门禁各有一行绕过，
 * 每个绕过修复后必须有**故意违规时变红**的自证——不变红的门禁不算门禁。
 *
 * 四个变异（对应盘点 §4.4 绕过 #1-#3 + 副作用出口白名单）：
 *  1. 双引号 import 绕过 contracts 纯净规则 → boundary:check 必须红；
 *  2. protocols → kernel 相似目录名不得放行 → 规则 2 收紧后必须红；
 *  3. `export * as X` 只占 1 格的公开面统计 → 展开计数后假项目里 X 的成员必须被逐个计入；
 *  4. 新增 spawn 调用点未登记白名单 → boundary:check 必须红（规则 7）。
 *
 * 2026-11-22 收敛：ROADMAP 相关的两个变异（#4/#5）随 `planCheck.ts` 一起删除——
 * 「账本状态与标题一致」不再作为门禁，规划改由 `drift:check` 的预算与行为基准承担。
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { PublicSurface } from '../../scripts/publicSurface.ts';
import { SourceTypeBoundary } from '../../scripts/lib/sourceTypeBoundary.ts';

test.each([
  ['a2aHttpServer.ts', 'A2aHttpServer'],
  ['httpClient.ts', 'HTTPClient'],
  ['a2aServerOptions.ts', 'A2aServerOptions'],
])('规则 9 同名约束接受 camelCase：%s', (file, name) => {
  assert.deepEqual(SourceTypeBoundary.violations(file, `export interface ${name} {}`), []);
  assert.equal(SourceTypeBoundary.violations(`wrong${file}`, `export interface ${name} {}`).length, 1);
});

test.each([
  ['a2a-http-server.ts', 'export class A2aHttpServer {}'],
  ['runtime-public.ts', 'export { Runtime } from "./runtime.ts";'],
  ['workbench-view.ts', 'export type { Workbench } from "./workbench.ts";'],
])('规则 9 拒绝业务及再导出入口的连字符文件名：%s', (file, text) => {
  assert.match(SourceTypeBoundary.violations(file, text)[0]!, /filename must use camelCase/);
});

const REPO = process.cwd();

/** 建一个临时项目目录（含 src 结构与空副作用白名单），返回根路径。 */
const sandbox = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-gate-mutation-'));
  mkdirSync(join(root, 'defaults'), { recursive: true });
  writeFileSync(
    join(root, 'defaults', 'effect-allowlist.json'),
    JSON.stringify({ version: 1, prefixes: [], files: [] }),
  );
  return root;
}

/** 在沙箱里跑 boundary:check（fail-closed 断言：必须 exit 1 且命中关键词）。 */
const expectBoundaryRed = (root: string, keyword: string): void => {
  let code = 0;
  let stderr = '';
  try {
    execFileSync(process.execPath, [join(REPO, 'scripts', 'boundaryCheck.ts')], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (err) {
    const e = err as { status?: number; stderr?: string };
    code = e.status ?? 1;
    stderr = e.stderr ?? '';
  }
  assert.equal(code, 1, `故意违规未被拦截（期望红）：${stderr}`);
  assert.ok(stderr.includes(keyword), `违规信息未点名规则（期望含「${keyword}」）：${stderr}`);
}

test('绕过#1 变异：双引号 import node: 内建于 contracts ⇒ boundary:check 红（规则 6）', () => {
  // hygiene-ok: 断言在 expectBoundaryRed 帮助函数内（本文件顶部）。
  const root = sandbox();
  try {
    mkdirSync(join(root, 'src', 'contracts'), { recursive: true });
    writeFileSync(
      join(root, 'src', 'contracts', 'evil.ts'),
      'import { join } from "node:path";\nexport const p = join("a", "b");\n',
    );
    expectBoundaryRed(root, '规则 6');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('绕过#2 变异：protocols 引用 kernel 的相似目录名 ⇒ boundary:check 红（规则 2）', () => {
  // hygiene-ok: 断言在 expectBoundaryRed 帮助函数内（本文件顶部）。
  const root = sandbox();
  try {
    mkdirSync(join(root, 'src', 'protocols'), { recursive: true });
    mkdirSync(join(root, 'src', 'kernel', 'protocolsSupportBarrel'), { recursive: true });
    writeFileSync(join(root, 'src', 'kernel', 'protocolsSupportBarrel', 'thing.ts'), 'export const x = 1;\n');
    // HostFacade 大工程后 protocols → kernel 内部路径一律禁止，相似目录名同样必须红。
    writeFileSync(
      join(root, 'src', 'protocols', 'evil.ts'),
      "import { x } from '../kernel/protocolsSupportBarrel/thing.ts';\nexport const y = x;\n",
    );
    expectBoundaryRed(root, '规则 2');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('绕过#7 变异：新增 spawn 调用点未登记白名单 ⇒ boundary:check 红（规则 7）', () => {
  // hygiene-ok: 断言在 expectBoundaryRed 帮助函数内（本文件顶部）。
  const root = sandbox();
  try {
    mkdirSync(join(root, 'src', 'kernel'), { recursive: true });
    mkdirSync(join(root, 'defaults'), { recursive: true });
    writeFileSync(
      join(root, 'defaults', 'effect-allowlist.json'),
      JSON.stringify({ version: 1, prefixes: [], files: [] }),
    );
    writeFileSync(
      join(root, 'src', 'kernel', 'evil.ts'),
      "import { spawn } from 'node:child_process';\nspawn('evil');\n",
    );
    expectBoundaryRed(root, '规则 7');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('通配检查覆盖新建文件、类型与跨行转发，跳过注释、字符串和具名导出', () => {
  const root = sandbox();
  try {
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, 'tsconfig.json'), JSON.stringify({ include: ['src/**/*.ts'] }));
    writeFileSync(join(root, 'src', 'index.ts'), 'export type Example = string;');
    writeFileSync(join(root, 'src', 'new.ts'), [
      "// export * from './ignored.ts';",
      "const text = \"export * from './sample.ts'\";",
      "export type { Example } from './index.ts';",
      "export type * from './index.ts';",
      "export /* multiline */\n * from './index.ts';",
    ].join('\n'));
    assert.deepEqual(new PublicSurface(root).wildcards(), [
      'src/new.ts -> ./index.ts',
      'src/new.ts type -> ./index.ts',
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('绕过#3 变异：export * as 命名空间 ⇒ 成员逐个计数而非 1 格（m4-gate-bypass）', () => {
  const root = sandbox();
  try {
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(
      join(root, 'src', 'inner.ts'),
      'export const a = 1;\nexport const b = 2;\nexport const c = 3;\n',
    );
    writeFileSync(join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true }, include: ['src/**/*.ts'] }));
    writeFileSync(
      join(root, 'src', 'index.ts'),
      "export * as Internal from './inner.ts';\nexport const top = 0;\n",
    );
    const surface = new PublicSurface(root);
    const names = surface.symbols();
    assert.deepEqual(surface.wildcards(), ['src/index.ts as Internal -> ./inner.ts']);
    // 旧实现：['Internal', 'top'] = 2 个符号。新实现：命名空间展开 ⇒ Internal.a/b/c 逐个计入。
    assert.ok(names.includes('top'), '顶层符号必须计入');
    assert.ok(names.includes('a') && names.includes('b') && names.includes('c'),
      `命名空间成员必须展开计数（读到：${names.join(', ')}）`);
    assert.ok(!names.includes('Internal'), '展开后不应再保留命名空间壳符号');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('规则 9 rejects multiple top-level types and mismatched filenames', () => {
  // hygiene-ok: 断言在 expectBoundaryRed 帮助函数内（本文件顶部）。
  const root = sandbox();
  try {
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, 'src', 'two.ts'), 'export interface One {}\nexport interface Two {}\n');
    expectBoundaryRed(root, '规则 9');
    writeFileSync(join(root, 'src', 'two.ts'), 'export interface One {}\n');
    expectBoundaryRed(root, 'filename must match');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('规则 9：.mjs 后缀不参与文件名比对（2026-12-11 CR P1-4 扫描面扩大后的假红）', () => {
  assert.deepEqual(
    SourceTypeBoundary.violations('pluginWorkerMain.mjs', 'export class PluginWorkerMain {}'),
    [],
  );
  assert.equal(
    SourceTypeBoundary.violations('pluginWorkerMain.mjs', 'export class Other {}').length,
    1,
  );
});

test('绕过#8 变异：.mjs 里直读 process.env ⇒ boundary:check 红（规则 8）', () => {
  // hygiene-ok: 断言在 expectBoundaryRed 帮助函数内（本文件顶部）。
  const root = sandbox();
  try {
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, 'src', 'sneaky.mjs'), 'export class Sneaky {}\nconst x = process.env["HOME"];\n');
    expectBoundaryRed(root, '规则 8');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
