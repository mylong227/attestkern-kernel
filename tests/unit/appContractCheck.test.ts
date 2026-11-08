/**
 * TS 消费方契约判据（2026-11-08 巡检 §6.3）。
 *
 * 覆盖四条契约的正/负向：钉定形态 / 安装一致 / 导入闭包 / extensions 影子面。其中
 * 「影子面必须穿透 curated 子路径的再导出桶」是本轮实锤漏检（5 件同体副本 + 6 个类型
 * 在门禁全绿时滞留），夹具专门用「桶里承诺、extensions 同名实现」复现。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';

import { GateScriptLoader } from './gateScriptLoader.ts';

const REPO = fileURLToPath(new URL('../..', import.meta.url));

interface ContractResult {
  status: string;
  problems: string[];
  notes: string[];
}

interface AppContractCheckLike {
  evaluate(options: { kernelRoot: string; appRoot: string }): ContractResult;
  checkDependency(appPackage: Record<string, unknown>, problems: string[]): string | undefined;
  collectPromisedNames(
    kernelRoot: string,
    exists: (path: string) => boolean,
    readText: (path: string) => string,
  ): Map<string, string[]>;
}

const loadGate = async (): Promise<AppContractCheckLike> => {
  const module = await GateScriptLoader.load<{ AppContractCheck: AppContractCheckLike }>(
    REPO,
    'scripts/lib/appContractCheck.mjs',
  );
  return module.AppContractCheck;
};

/** 夹具选项：在基线上逐项注入漂移。 */
interface FixtureOptions {
  /** 钉定版本（缺省与内核一致）。 */
  readonly pin?: string;
  /** node_modules 里的已安装版本（缺省同钉定）。 */
  readonly installed?: string;
  /** extensions 里放一个与**桶承诺**同名的实现。 */
  readonly shadow?: boolean;
  /** 业务代码直接导入未承诺路径。 */
  readonly unpromisedImport?: boolean;
  /** 业务代码绕过对接面直接导入（承诺路径）。 */
  readonly offSurfaceImport?: boolean;
  /** `src/host/kernel/` 之外的导入落在哪个文件（缺省 `src/apps/leak.ts`）。 */
  readonly offSurfaceFile?: string;
}

/**
 * 建内核仓 + 应用仓夹具。
 * @param options 漂移注入项。
 * @returns 两个仓根（调用方负责清理）。
 */
const fixture = (options: FixtureOptions = {}): { kernel: string; app: string } => {
  const kernel = mkdtempSync(join(tmpdir(), 'omni-contract-kernel-'));
  const app = mkdtempSync(join(tmpdir(), 'omni-contract-app-'));
  const pin = options.pin ?? '0.1.0-alpha.14';
  const installed = options.installed ?? pin;

  writeFileSync(
    join(kernel, 'package.json'),
    JSON.stringify({
      name: '@omniharness/kernel',
      version: '0.1.0-alpha.14',
      exports: {
        '.': './dist/index.js',
        './barrel': './dist/barrel.js',
        './kernel/x/widget.js': './dist/kernel/x/widget.js',
      },
    }),
  );
  mkdirSync(join(kernel, 'dist', 'kernel', 'x'), { recursive: true });
  writeFileSync(join(kernel, 'dist', 'index.d.ts'), 'export {};\n');
  writeFileSync(join(kernel, 'dist', 'barrel.d.ts'), "export { Widget } from './kernel/x/widget.ts';\n");
  writeFileSync(join(kernel, 'dist', 'kernel', 'x', 'widget.d.ts'), 'export declare class Widget {}\n');

  writeFileSync(
    join(app, 'package.json'),
    JSON.stringify({ name: 'fixture-app', version: '0.0.0', dependencies: { '@omniharness/kernel': `file:vendor/omniharness-kernel-${pin}.tgz` } }),
  );
  const installedPackage = join(app, 'node_modules', '@omniharness', 'kernel');
  mkdirSync(installedPackage, { recursive: true });
  writeFileSync(join(installedPackage, 'package.json'), JSON.stringify({ version: installed }));

  const surface = join(app, 'src', 'host', 'kernel');
  mkdirSync(surface, { recursive: true });
  writeFileSync(
    join(surface, 'util.ts'),
    options.unpromisedImport === true
      ? "export { Ghost } from '@omniharness/kernel/kernel/x/ghost.js';\n"
      : "export { Widget } from '@omniharness/kernel/kernel/x/widget.js';\n",
  );
  const extensions = join(app, 'src', 'host', 'extensions', 'demo');
  mkdirSync(extensions, { recursive: true });
  writeFileSync(
    join(extensions, 'thing.ts'),
    options.shadow === true ? 'export class Widget {}\n' : 'export class Thing {}\n',
  );
  if (options.offSurfaceImport === true) {
    const leak = join(app, ...(options.offSurfaceFile ?? 'src/apps/leak.ts').split('/'));
    mkdirSync(join(leak, '..'), { recursive: true });
    writeFileSync(leak, "export { Widget } from '@omniharness/kernel/barrel';\n");
  }
  return { kernel, app };
};

/**
 * 在夹具上跑一次契约核对。
 * @param options 漂移注入项。
 * @returns 核对结果（夹具已清理）。
 */
const evaluateFixture = async (options: FixtureOptions = {}): Promise<ContractResult> => {
  const gate = await loadGate();
  const { kernel, app } = fixture(options);
  try {
    return gate.evaluate({ kernelRoot: kernel, appRoot: app });
  } finally {
    rmSync(kernel, { recursive: true, force: true });
    rmSync(app, { recursive: true, force: true });
  }
};

test('PASS：钉定一致 / 导入在承诺面 / extensions 无影子', async () => {
  const result = await evaluateFixture();
  assert.equal(result.status, 'ok', result.problems.join(' / '));
  assert.ok(result.notes.some((note) => note.includes('钉定：0.1.0-alpha.14')));
});

test('FAIL：extensions 同名实现与**桶再导出**承诺撞名（实锤漏检回归）', async () => {
  const result = await evaluateFixture({ shadow: true });
  assert.equal(result.status, 'fail');
  assert.ok(result.problems.some((problem) => problem.includes('Widget') && problem.includes('barrel.d.ts')));
});

test('FAIL：业务代码导入未承诺路径', async () => {
  const result = await evaluateFixture({ unpromisedImport: true });
  assert.equal(result.status, 'fail');
  assert.ok(result.problems.some((problem) => problem.includes('未承诺')));
});

test('FAIL：业务代码绕过 src/host/kernel 直接导入内核包', async () => {
  const result = await evaluateFixture({ offSurfaceImport: true });
  assert.equal(result.status, 'fail');
  assert.ok(result.problems.some((problem) => problem.includes('绕过对接面')));
});

test('FAIL：钉定形态非法 / 安装版本与钉定不一致', async () => {
  const gate = await loadGate();
  const problems: string[] = [];
  assert.equal(gate.checkDependency({ dependencies: {} }, problems), undefined);
  assert.equal(gate.checkDependency({ dependencies: { '@omniharness/kernel': '^0.1.0' } }, problems), undefined);
  assert.equal(problems.length, 2);

  const drift = await evaluateFixture({ installed: '0.1.0-alpha.13' });
  assert.equal(drift.status, 'fail');
  assert.ok(drift.problems.some((problem) => problem.includes('已安装内核版本')));
});

test('钉定版本落后内核工作树：只提示不失败（应用只能消费已发布 tag）', async () => {
  const gate = await loadGate();
  const { kernel, app } = fixture();
  try {
    const kernelPackage = JSON.parse(readFileSync(join(kernel, 'package.json'), 'utf8'));
    writeFileSync(
      join(kernel, 'package.json'),
      JSON.stringify({ ...kernelPackage, version: '0.1.0-alpha.15' }),
    );
    const result = gate.evaluate({ kernelRoot: kernel, appRoot: app });
    assert.equal(result.status, 'ok', result.problems.join(' / '));
    assert.ok(result.notes.some((note) => note.includes('发版后需重新 vendor')));
  } finally {
    rmSync(kernel, { recursive: true, force: true });
    rmSync(app, { recursive: true, force: true });
  }
});
