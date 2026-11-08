/**
 * 门禁变异判据（m4-gate-bypass，2026-11-04）：盘点查实四个门禁各有一行绕过，
 * 每个绕过修复后必须有**故意违规时变红**的自证——不变红的门禁不算门禁。
 *
 * 五个变异（对应盘点 §4.4 绕过 #1-#4 + 2026-11-08 标题状态 #5）：
 *  1. 双引号 import 绕过 contracts 纯净规则 → boundary:check 必须红；
 *  2. 目录名含 'protocolsSupport' 的子串匹配放行 → 精确匹配后必须红；
 *  3. `export * as X` 只占 1 格的公开面统计 → 展开计数后假项目里 X 的成员必须被逐个计入；
 *  4. ROADMAP 任意位置的 3 列日期行被当人工复核记录 → 只认 §6 段且 id 必须存在，越界即红；
 *  5. 状态账 done 但章节标题 ⏳ → 标题状态必须与账本一致。
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { computePublicSymbols } from '../../scripts/publicSurface.mjs';

const REPO = process.cwd();

/** 建一个临时项目目录（含 src 结构），返回根路径。 */
const sandbox = (): string => {
  return mkdtempSync(join(tmpdir(), 'omni-gate-mutation-'));
}

/** 在沙箱里跑 boundary:check（fail-closed 断言：必须 exit 1 且命中关键词）。 */
const expectBoundaryRed = (root: string, keyword: string): void => {
  let code = 0;
  let stderr = '';
  try {
    execFileSync(process.execPath, [join(REPO, 'scripts', 'boundaryCheck.mjs')], {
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

test('绕过#2 变异：protocols 引用 protocolsSupportBarrel 目录 ⇒ boundary:check 红（规则 2）', () => {
  const root = sandbox();
  try {
    mkdirSync(join(root, 'src', 'protocols'), { recursive: true });
    mkdirSync(join(root, 'src', 'kernel', 'protocolsSupportBarrel'), { recursive: true });
    writeFileSync(join(root, 'src', 'kernel', 'protocolsSupportBarrel', 'thing.ts'), 'export const x = 1;\n');
    // 旧实现 target.includes('kernel/protocolsSupport') 为 true ⇒ 放行；新实现要求精确 .ts 端点 ⇒ 红。
    writeFileSync(
      join(root, 'src', 'protocols', 'evil.ts'),
      "import { x } from '../kernel/protocolsSupportBarrel/thing.ts';\nexport const y = x;\n",
    );
    expectBoundaryRed(root, '规则 2');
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
    const names = computePublicSymbols(root);
    // 旧实现：['Internal', 'top'] = 2 个符号。新实现：命名空间展开 ⇒ Internal.a/b/c 逐个计入。
    assert.ok(names.includes('top'), '顶层符号必须计入');
    assert.ok(names.includes('a') && names.includes('b') && names.includes('c'),
      `命名空间成员必须展开计数（读到：${names.join(', ')}）`);
    assert.ok(!names.includes('Internal'), '展开后不应再保留命名空间壳符号');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('绕过#5 变异：状态账 done 但章节标题 ⏳ ⇒ plan:check 红', () => {
  const root = sandbox();
  try {
    writeFileSync(
      join(root, 'roadmap.md'),
      [
        '# R',
        '',
        '### M9 伪造 ⏳',
        '',
        '## 4. 状态账',
        '',
        '| 里程碑 | 状态 | 预算 | 判据 |',
        '| ------ | ---- | ---- | ---- |',
        '| M9 伪造 | ✅ done | - | m2-consumer |',
        '',
        '## 6. 人工复核记录',
        '',
        '| 日期 | 判据 | 证据 |',
        '| ---- | ---- | ---- |',
        '| 2026-11-04 | m2-consumer | 标题状态必须与账本一致 |',
        '',
      ].join('\n'),
    );
    let code = 0;
    let stderr = '';
    try {
      execFileSync(
        process.execPath,
        [join(REPO, 'scripts', 'planCheck.mjs'), join(root, 'roadmap.md')],
        { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
      );
    } catch (err) {
      const e = err as { status?: number; stderr?: string };
      code = e.status ?? 1;
      stderr = e.stderr ?? '';
    }
    assert.equal(code, 1, `标题状态漂移未被拦截（期望红）：${stderr}`);
    assert.ok(stderr.includes('章节标题状态'), stderr);
    assert.ok(stderr.includes('M9'), stderr);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('绕过#4 变异：§6 之外的人工记录行 / 不存在的判据 id ⇒ plan:check 红', () => {
  const root = sandbox();
  try {
    // 迷你 ROADMAP：M9 里程碑（done）引用真实存在的 manual 判据 m2-consumer；
    // §6 表为空——「记录」写在 §3 决策日志（越界位置）且 id 是编造的（m2-fake）。
    writeFileSync(
      join(root, 'roadmap.md'),
      [
        '# R',
        '',
        '## 3. 决策日志',
        '',
        '| 2026-11-04 | m2-fake | 在决策表里伪造的记录行（旧实现会放行） |',
        '',
        '## 4. 状态账',
        '',
        '| 里程碑 | 状态 | 预算 | 判据 |',
        '| ------ | ---- | ---- | ---- |',
        '| M9 伪造 | ✅ done | - | m2-consumer |',
        '',
        '## 6. 人工复核记录',
        '',
        '| 日期 | 判据 | 证据 |',
        '| ---- | ---- | ---- |',
        '| 2026-11-04 | m2-nope | 在 §6 里写的不存在判据 id（必须红） |',
        '',
      ].join('\n'),
    );
    let code = 0;
    let stderr = '';
    try {
      execFileSync(
        process.execPath,
        [join(REPO, 'scripts', 'planCheck.mjs'), join(root, 'roadmap.md')],
        { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
      );
    } catch (err) {
      const e = err as { status?: number; stderr?: string };
      code = e.status ?? 1;
      stderr = e.stderr ?? '';
    }
    assert.equal(code, 1, `伪造记录未被拦截（期望红）：${stderr}`);
    assert.ok(stderr.includes('不存在的判据 id') && stderr.includes('m2-nope'), stderr);
    assert.ok(stderr.includes('M9 标 done'), 'm2-consumer 未过 ⇒ done 状态必须被双向对账抓住');
    assert.ok(!stderr.includes('人工判据已记录'), '§3 里的伪造记录行不得被采信（manual 只认 §6）');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
