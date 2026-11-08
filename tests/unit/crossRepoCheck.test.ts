/**
 * 跨仓漂移门禁判据（2026-11-08 巡检 §6.2）。
 *
 * 真实仓里两个内核共用 `dangerous-commands.json`，但两仓 CI 互不触发；本门禁把
 * 「真源形状 / Rust 消费侧契约 / cargo 可执行证据」三层核对做成可注入、可单测的类，
 * 避免再出现「build.rs 指向已不存在的路径却无人发现」。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';

import { GateScriptLoader } from './gateScriptLoader.ts';

const REPO = fileURLToPath(new URL('../..', import.meta.url));

interface Evaluation {
  status: string;
  problems: string[];
  notes: string[];
}

interface CrossRepoCheckLike {
  evaluate(options?: Record<string, unknown>): Evaluation;
  checkSource(text: string, problems: string[]): { patterns: number; flagSets: number } | undefined;
  resolveAppRepo(
    kernelRoot: string,
    explicit: string | undefined,
    exists: (path: string) => boolean,
  ): string | undefined;
}

const loadGate = async (): Promise<CrossRepoCheckLike> => {
  const module = await GateScriptLoader.load<{ CrossRepoCheck: CrossRepoCheckLike }>(
    REPO,
    'scripts/crossRepoCheck.mjs',
  );
  return module.CrossRepoCheck;
};

const SOURCE_OK = JSON.stringify({
  patterns: ['rm -rf'],
  flagSets: [{ command: 'rm', label: 'rm(recursive+force)', all: [['-r', '-R'], ['-f', '--force']] }],
});

const BUILD_OK = 'fn main(){ let _ = env::var("OMNI_KERNEL_SRC"); join("..","..","omniharness-kernel"); }';
const SANDBOX_OK = 'pub fn x(){ DANGEROUS_FLAG_SETS; path_contains(); }';

/** 建一个内核仓 + 应用仓夹具。 */
const fixture = (source = SOURCE_OK, build = BUILD_OK, sandbox = SANDBOX_OK): { kernel: string; app: string } => {
  const kernel = mkdtempSync(join(tmpdir(), 'omni-cross-kernel-'));
  const app = mkdtempSync(join(tmpdir(), 'omni-cross-app-'));
  mkdirSync(join(kernel, 'src', 'kernel', 'adapters', 'sandbox'), { recursive: true });
  writeFileSync(join(kernel, 'src', 'kernel', 'adapters', 'sandbox', 'dangerous-commands.json'), source);
  mkdirSync(join(app, 'crates', 'omni-core', 'src'), { recursive: true });
  writeFileSync(join(app, 'crates', 'omni-core', 'build.rs'), build);
  writeFileSync(join(app, 'crates', 'omni-core', 'src', 'sandbox.rs'), sandbox);
  return { kernel, app };
};

const withFixture = async (run: (gate: CrossRepoCheckLike, kernel: string, app: string) => void): Promise<void> => {
  const gate = await loadGate();
  const { kernel, app } = fixture();
  try {
    run(gate, kernel, app);
  } finally {
    rmSync(kernel, { recursive: true, force: true });
    rmSync(app, { recursive: true, force: true });
  }
};

const okCargo = (): { status: number; tail: string } => ({ status: 0, tail: '' });

test('PASS：真源形状 + Rust 消费侧契约 + cargo 通过', async () => {
  await withFixture((gate, kernel, app) => {
    const result = gate.evaluate({ kernelRoot: kernel, appRepo: app, required: true, runCargo: okCargo });
    assert.equal(result.status, 'ok', result.problems.join(' / '));
    assert.ok(result.notes.some((note) => note.includes('cargo test')));
  });
});

test('SKIP：没有应用仓且未要求 → 跳过；REQUIRED 时失败', async () => {
  await withFixture((gate, kernel) => {
    const skipped = gate.evaluate({
      kernelRoot: kernel,
      appRepo: join(kernel, 'missing-app'),
      required: false,
      runCargo: okCargo,
    });
    assert.equal(skipped.status, 'skip');
    const failed = gate.evaluate({
      kernelRoot: kernel,
      appRepo: join(kernel, 'missing-app'),
      required: true,
      runCargo: okCargo,
    });
    assert.equal(failed.status, 'fail');
    assert.ok(failed.problems[0]?.includes('未找到应用仓'));
  });
});

test('FAIL：真源缺 flagSets（Rust 结构规则无来源）', async () => {
  await withFixture((gate, kernel, app) => {
    const result = gate.evaluate({
      kernelRoot: kernel,
      appRepo: app,
      required: true,
      runCargo: okCargo,
      readText: (path: string) =>
        path.endsWith('dangerous-commands.json') ? JSON.stringify({ patterns: ['rm -rf'] }) : 'x',
    });
    assert.equal(result.status, 'fail');
    assert.ok(result.problems.some((problem) => problem.includes('flagSets')));
  });
});

test('FAIL：Rust build.rs/sandbox.rs 契约缺失', async () => {
  await withFixture((gate, kernel, app) => {
    const result = gate.evaluate({
      kernelRoot: kernel,
      appRepo: app,
      required: true,
      runCargo: okCargo,
      readText: (path: string) => {
        if (path.endsWith('dangerous-commands.json')) return SOURCE_OK;
        if (path.endsWith('build.rs')) return 'fn main() {}';
        return 'pub fn x() {}';
      },
    });
    assert.equal(result.status, 'fail');
    assert.ok(result.problems.some((problem) => problem.includes('OMNI_KERNEL_SRC')));
    assert.ok(result.problems.some((problem) => problem.includes('DANGEROUS_FLAG_SETS')));
  });
});

test('FAIL：cargo 可执行证据失败；工具链缺失时 SKIP（REQUIRED 则失败）', async () => {
  await withFixture((gate, kernel, app) => {
    const failed = gate.evaluate({
      kernelRoot: kernel,
      appRepo: app,
      required: true,
      runCargo: () => ({ status: 101, tail: 'test failed' }),
    });
    assert.equal(failed.status, 'fail');
    assert.ok(failed.problems.some((problem) => problem.includes('exit=101')));

    const skipped = gate.evaluate({
      kernelRoot: kernel,
      appRepo: app,
      required: false,
      runCargo: () => 'unavailable',
    });
    assert.equal(skipped.status, 'skip');

    const required = gate.evaluate({
      kernelRoot: kernel,
      appRepo: app,
      required: true,
      runCargo: () => 'unavailable',
    });
    assert.equal(required.status, 'fail');
  });
});

test('checkSource：合法形状返回计数，非法形状逐项报错', async () => {
  const gate = await loadGate();
  const problems: string[] = [];
  assert.deepEqual(gate.checkSource(SOURCE_OK, problems), { patterns: 1, flagSets: 1 });
  assert.deepEqual(problems, []);
  assert.equal(gate.checkSource('not-json', problems), undefined);
  assert.equal(gate.checkSource('{"patterns":[]}', problems), undefined);
  assert.ok(problems.length >= 2);
});

test('resolveAppRepo：显式路径优先于兄弟目录；无 crates/omni-core 时忽略', async () => {
  const gate = await loadGate();
  const kernel = mkdtempSync(join(tmpdir(), 'omni-cross-resolve-'));
  const app = mkdtempSync(join(tmpdir(), 'omni-cross-resolve-app-'));
  try {
    mkdirSync(join(app, 'crates', 'omni-core'), { recursive: true });
    writeFileSync(join(app, 'crates', 'omni-core', 'build.rs'), BUILD_OK);
    const resolved = gate.resolveAppRepo(kernel, app, (path: string) => path.startsWith(app));
    assert.equal(resolved, app);
  } finally {
    rmSync(kernel, { recursive: true, force: true });
    rmSync(app, { recursive: true, force: true });
  }
});
