/**
 * FilesystemBundlePatchReader 契约测试（阶段 2 步骤 1）：验证 fs 平台的 warn-and-skip 语义。
 *
 * 这些失败分支（目录不存在/不可读、文件不可读）经 facade 正常路径测不到，
 * 直接构造 reader 用真实临时目录验证：任何 fs 异常都不抛出、只告警并跳过，绝不 brick 配置。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test, vi } from 'vitest';

import { FilesystemBundlePatchReader } from '../../../src/kernel/config/filesystemBundlePatchReader.ts';

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'attestkern-bpreader-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const captureStderr = <T>(run: () => T): { readonly result: T; readonly text: string } => {
  const spy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  try {
    const result = run();
    return { result, text: spy.mock.calls.map((call) => String(call[0])).join('') };
  } finally {
    spy.mockRestore();
  }
};

test('目录不存在返回空数组、不告警', () => {
  const { result, text } = captureStderr(() => new FilesystemBundlePatchReader().read(join(root, 'absent')));
  assert.deepEqual(result, []);
  assert.equal(text, '');
});

test('读取目录下的 JSON 文件，去 BOM、按文件名排序；忽略非 JSON 文件', () => {
  const dir = join(root, '.attestkern', 'bundle-patches');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'b.json'), '{"patches":[]}', 'utf8');
  writeFileSync(join(dir, 'a.json'), '\uFEFF{"patches":[]}', 'utf8');
  writeFileSync(join(dir, 'ignore.txt'), 'not json', 'utf8');
  const files = new FilesystemBundlePatchReader().read(root);
  assert.deepEqual(
    files.map((f) => f.name),
    ['a.json', 'b.json'],
  );
  assert.equal(files[0]?.text, '{"patches":[]}', 'BOM 已剥离');
});

test('单个补丁文件不可读时告警并跳过，不影响其它文件（warn-and-skip）', () => {
  const dir = join(root, '.attestkern', 'bundle-patches');
  mkdirSync(dir, { recursive: true });
  // 以 .json 结尾的子目录：readFileSync 读目录稳定抛 EISDIR（跨平台可靠），触发读失败 catch。
  mkdirSync(join(dir, 'broken.json'));
  writeFileSync(join(dir, 'good.json'), '{"patches":[]}', 'utf8');
  const { result, text } = captureStderr(() => new FilesystemBundlePatchReader().read(root));
  assert.deepEqual(result.map((f) => f.name), ['good.json']);
  assert.match(text, /无法解析 bundle 补丁层: broken\.json/);
});
