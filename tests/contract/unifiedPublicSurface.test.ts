/**
 * 大一统公开面判据：`package.json` exports（14 条）必须与 `docs/API.md`、`README.md`
 * 的 curated 清单一致，且 `pkg.subpaths` 预算不得高于实际条数——文档/预算/代码三处漂移即红。
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { test } from 'vitest';

const root = resolve(import.meta.dirname, '..', '..');
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as {
  exports: Record<string, unknown>;
};
const budget = JSON.parse(readFileSync(resolve(root, 'defaults/convergence-budget.json'), 'utf8')) as {
  metrics: { 'pkg.subpaths': { max: number } };
};
const api = readFileSync(resolve(root, 'docs/API.md'), 'utf8');
const readme = readFileSync(resolve(root, 'README.md'), 'utf8');

test('模块手册与 ADR 归属、包入口、测试文件及门禁统计一致', async () => {
  const { stdout } = await promisify(execFile)(process.execPath, ['scripts/moduleDocs.ts', '--check'], {
    cwd: root, timeout: 20_000,
  });
  assert.match(stdout, /\[docs:modules\] OK/u);
});

/** 根入口为 `@attestkern/kernel`，其余取 `./x` → `/x` 作为文档中的可检索片段。 */
const suffixes = Object.keys(pkg.exports)
  .filter((key) => key !== './package.json')
  .map((key) => (key === '.' ? '@attestkern/kernel' : key.slice(1)));

test('公开面大一统：exports / docs/API / README / 预算四处一致', () => {
  assert.equal(Object.keys(pkg.exports).length, 14, 'exports 必须是 14 条（2 根 + 12 curated）');
  assert.equal(budget.metrics['pkg.subpaths'].max, 14, 'pkg.subpaths 预算必须与实际条数一致');
  for (const suffix of suffixes) {
    assert.ok(api.includes(suffix), `docs/API.md 缺少子路径：${suffix}`);
  }
  for (const suffix of suffixes.filter((item) => item !== '@attestkern/kernel')) {
    assert.ok(readme.includes(`@attestkern/kernel${suffix}`), `README.md 缺少子路径：${suffix}`);
  }
});
