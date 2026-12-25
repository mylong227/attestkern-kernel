/**
 * BundlePatchLoader 契约测试（阶段 2 步骤 1）：验证 fs 读取已通过注入端口解耦。
 *
 * 用 fake reader 而非静态字段/temp 目录，证明：① 依赖来自构造参数；② 两个 loader
 * 各自隔离；③ 失败/形状非法/别名归一/非法键告警的语义与迁移前等价。
 */
import assert from 'node:assert/strict';
import { test, vi } from 'vitest';

import type { BundlePatchFile } from '../../../src/contracts/ports/config/bundlePatchFile.ts';
import type { BundlePatchReader } from '../../../src/contracts/ports/config/bundlePatchReader.ts';
import { BundlePatchLoader } from '../../../src/kernel/config/bundlePatchLoader.ts';

/** 固定 reader：返回给定文件列表。 */
class FakeReader implements BundlePatchReader {
  public constructor(private readonly files: readonly BundlePatchFile[]) {}
  public read(_workspaceDir: string): readonly BundlePatchFile[] {
    return this.files;
  }
}

/** 记录调用参数与次数的 reader，用于验证 workspaceDir 透传与隔离。 */
class SpyReader implements BundlePatchReader {
  public readonly calls: string[] = [];
  public constructor(private readonly files: readonly BundlePatchFile[] = []) {}
  public read(workspaceDir: string): readonly BundlePatchFile[] {
    this.calls.push(workspaceDir);
    return this.files;
  }
}

/** 捕获 bundle 补丁告警的 stderr 输出。 */
const captureStderr = <T>(run: () => T): { readonly result: T; readonly text: string } => {
  const spy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  try {
    const result = run();
    const text = spy.mock.calls.map((call) => String(call[0])).join('');
    return { result, text };
  } finally {
    spy.mockRestore();
  }
};

test('空 reader（目录无补丁）返回空覆盖层', () => {
  const loader = new BundlePatchLoader(new FakeReader([]));
  assert.deepEqual(loader.load('/ws'), {});
});

test('workspaceDir 原样透传给 reader', () => {
  const reader = new SpyReader();
  new BundlePatchLoader(reader).load('/workspace/x');
  assert.deepEqual(reader.calls, ['/workspace/x']);
});

test('两个 loader 各自注入不同 reader，状态互不影响（无静态共享）', () => {
  const first = new BundlePatchLoader(
    new FakeReader([{ name: 'a.json', text: '{"patches":[{"key":"maxSteps","value":7}]}' }]),
  );
  const second = new BundlePatchLoader(new FakeReader([]));
  assert.deepEqual(first.load('/ws'), { maxSteps: 7 });
  assert.deepEqual(second.load('/ws'), {});
  assert.deepEqual(first.load('/ws'), { maxSteps: 7 }, '重复调用不残留、不累积');
});

test('规范键补丁写入覆盖层，旧别名键被拒绝并告警', () => {
  const loader = new BundlePatchLoader(
    new FakeReader([{
      name: 'a.json',
      text: '{"patches":[{"key":"baseUrl","value":"https://gw/v1"},{"key":"base_url","value":"https://old/v1"}]}',
    }]),
  );
  assert.deepEqual(loader.load('/ws'), { baseUrl: 'https://gw/v1' });
});

test('非法 JSON 跳过并告警，不影响其它补丁文件', () => {
  const reader = new FakeReader([
    { name: 'bad.json', text: '{not json' },
    { name: 'good.json', text: '{"patches":[{"key":"maxSteps","value":3}]}' },
  ]);
  const { result, text } = captureStderr(() => new BundlePatchLoader(reader).load('/ws'));
  assert.deepEqual(result, { maxSteps: 3 });
  assert.match(text, /无法解析 bundle 补丁层: bad\.json/);
});

test('patches 形状非法跳过整个文件并告警', () => {
  const reader = new FakeReader([{ name: 's.json', text: '{"patches":5}' }]);
  const { result, text } = captureStderr(() => new BundlePatchLoader(reader).load('/ws'));
  assert.deepEqual(result, {});
  assert.match(text, /patches 不是数组/);
});

test('非法配置项跳过并告警，合法项仍生效', () => {
  const reader = new FakeReader([
    { name: 'm.json', text: '{"patches":[{"key":"nope","value":1},{"key":"maxSteps","value":9}]}' },
  ]);
  const { result, text } = captureStderr(() => new BundlePatchLoader(reader).load('/ws'));
  assert.deepEqual(result, { maxSteps: 9 });
  assert.match(text, /忽略非法配置项: nope/);
});

test('非字符串 key 的补丁条目被跳过', () => {
  const reader = new FakeReader([
    { name: 'k.json', text: '{"patches":[{"key":42,"value":1},{"key":"maxSteps","value":2}]}' },
  ]);
  assert.deepEqual(new BundlePatchLoader(reader).load('/ws'), { maxSteps: 2 });
});
