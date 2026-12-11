/**
 * 门禁的「0 文件 → 红」判据（2026-12-05 CR P2）。
 *
 * 遍历/路径回归让扫描面变空时，旧门禁会打印 OK（零违规）——永久假绿。
 * 本文件用空 `src/` 夹具 spawn 真脚本，断言 exit 1 且给出可读原因。
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, test } from 'vitest';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

/** 建一个最小项目根（空 src + 可选目录）。 */
const fixture = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-gate-empty-'));
  dirs.push(dir);
  mkdirSync(join(dir, 'src'), { recursive: true });
  mkdirSync(join(dir, 'scripts'), { recursive: true });
  mkdirSync(join(dir, 'tests'), { recursive: true });
  mkdirSync(join(dir, 'examples'), { recursive: true });
  mkdirSync(join(dir, 'defaults'), { recursive: true });
  writeFileSync(
    join(dir, 'defaults', 'effect-allowlist.json'),
    JSON.stringify({ version: 1, prefixes: [], files: [] }),
  );
  return dir;
};

/** 在夹具里跑门禁脚本，返回退出码与 stderr。 */
const runGate = (dir: string, script: string, args: readonly string[] = []): { code: number; stderr: string } => {
  try {
    execFileSync(process.execPath, [join(ROOT, 'scripts', script), ...args], {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { code: 0, stderr: '' };
  } catch (error) {
    const failure = error as { status?: number; stderr?: string };
    return { code: failure.status ?? 1, stderr: failure.stderr ?? '' };
  }
};

test('boundary:check：src 下 0 文件 ⇒ exit 1（不是 OK）', () => {
  const outcome = runGate(fixture(), 'boundaryCheck.ts');
  assert.equal(outcome.code, 1);
  assert.match(outcome.stderr, /没有可扫描/u);
});

test('arch:check：src 下 0 文件 ⇒ exit 1（不写空快照）', () => {
  const outcome = runGate(fixture(), 'archCheck.ts');
  assert.equal(outcome.code, 1);
  assert.match(outcome.stderr, /没有可扫描/u);
});

test('maturity:check：src 下 0 文件 ⇒ exit 1', () => {
  const outcome = runGate(fixture(), 'maturityCheck.ts');
  assert.equal(outcome.code, 1);
  assert.match(outcome.stderr, /没有可扫描/u);
});

test('style:check：扫描面为空 ⇒ exit 1', () => {
  const outcome = runGate(fixture(), 'styleCheck.ts');
  assert.equal(outcome.code, 1);
  assert.match(outcome.stderr, /扫描面为空/u);
});

test('god:check：src 下 0 个类 ⇒ exit 1（不是 OK）', () => {
  const outcome = runGate(fixture(), 'godClassCheck.ts');
  assert.equal(outcome.code, 1);
  assert.match(outcome.stderr, /扫描面为空/u);
});

test('god:check --update：实测高于基线 ⇒ exit 1（基线只降不升）', () => {
  const dir = fixture();
  writeFileSync(
    join(dir, 'src', 'Big.ts'),
    ['export class Big {', '  public a(): void {}', '  public b(): void {}', '  public c(): void {}', '}'].join('\n'),
  );
  writeFileSync(
    join(dir, 'defaults', 'god-class-budget.json'),
    JSON.stringify({ maxLines: 1, maxMethods: 1, maxMethodLines: 1 }),
  );
  const outcome = runGate(dir, 'godClassCheck.ts', ['--update']);
  assert.equal(outcome.code, 1);
  assert.match(outcome.stderr, /只降不升/u);
});
test('god:check：箭头函数属性与普通方法同口径计数（改写成箭头属性不得绕过棘轮）', () => {
  const dir = fixture();
  writeFileSync(
    join(dir, 'src', 'Big.ts'),
    [
      'export class Big {',
      '  public readonly arrow = async (): Promise<void> => {',
      '    const a = 1;',
      '    void a;',
      '  };',
      '  public method(): void {}',
      '}',
    ].join('\n'),
  );
  writeFileSync(
    join(dir, 'defaults', 'god-class-budget.json'),
    JSON.stringify({ maxLines: 100, maxMethods: 1, maxMethodLines: 5 }),
  );
  const outcome = runGate(dir, 'godClassCheck.ts');
  assert.equal(outcome.code, 1, '箭头属性必须计入方法数/最长方法行数');
  assert.match(outcome.stderr, /Big/u);
});
