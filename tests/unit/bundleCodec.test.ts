/**
 * `.ohb` 包读取器判据（`BundleCodec`，L0 → L1，2026-11-08）。
 *
 * 读取器是分发（验签）与评级（扫描）**共用的唯一 zip-store 解析点**——两边读到的内容不一致
 * 就等于绕过门禁。本套用例钉住：
 *  1. 多条目按本地文件头顺序读出，内容逐字节一致；
 *  2. 缺清单 / 清单非法 JSON / 非 zip / 空包 都给**可读原因**而不是抛错或"成功返回空包"；
 *  3. 与打包器（`Zip.zipStore`）真实往返。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';

import { BundleCodec, BUNDLE_MANIFEST_ENTRY } from '../../src/kernel/plugin/bundleCodec.ts';
import { BundleDecoder } from '../../src/kernel/plugin/bundleDecoder.ts';
import { BundleReader } from '../../src/kernel/plugin/bundleReader.ts';
import { Zip } from '../../src/kernel/plugin/zip.ts';

/** 在临时目录里写一个包并执行回调。 */
const withBundle = (entries: readonly { name: string; data: Buffer }[], run: (path: string) => void): void => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-bundle-'));
  const path = join(dir, 'skill.ohb');
  try {
    writeFileSync(path, Zip.zipStore(entries));
    run(path);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

test('往返：多条目按打包顺序读出，内容逐字节一致', () => {
  const manifest = JSON.stringify({ name: 'demo', version: '1.0.0' });
  withBundle(
    [
      { name: BUNDLE_MANIFEST_ENTRY, data: Buffer.from(manifest, 'utf8') },
      { name: 'index.js', data: Buffer.from('exports.run = () => 1;\n', 'utf8') },
    ],
    (path) => {
      const read = BundleCodec.readFiles(path);
      assert.equal(read.ok, true);
      if (!read.ok) return;
      assert.deepEqual([...read.files.keys()], [BUNDLE_MANIFEST_ENTRY, 'index.js']);
      assert.equal(read.files.get(BUNDLE_MANIFEST_ENTRY), manifest);
      assert.equal(read.files.get('index.js'), 'exports.run = () => 1;\n');
    },
  );
});

test('清单：存在时解析为对象；缺清单给可读原因（不是空对象）', () => {
  withBundle([{ name: 'index.js', data: Buffer.from('x', 'utf8') }], (path) => {
    const missing = BundleCodec.readManifestJson(path);
    assert.equal(missing.ok, false);
    assert.match(missing.ok ? '' : missing.reason, /bundle\.json/u);
  });
  withBundle(
    [{ name: BUNDLE_MANIFEST_ENTRY, data: Buffer.from('{"name":"demo"}', 'utf8') }],
    (path) => {
      const read = BundleCodec.readManifestJson(path);
      assert.equal(read.ok, true);
      assert.deepEqual(read.ok ? read.json : undefined, { name: 'demo' });
    },
  );
});

test('清单非法 JSON：可读拒绝', () => {
  withBundle([{ name: BUNDLE_MANIFEST_ENTRY, data: Buffer.from('{oops', 'utf8') }], (path) => {
    const read = BundleCodec.readManifestJson(path);
    assert.equal(read.ok, false);
    assert.match(read.ok ? '' : read.reason, /JSON/u);
  });
});

test('非 zip / 空包：不得"成功返回空包"', () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-bundle-bad-'));
  try {
    const garbage = join(dir, 'garbage.ohb');
    writeFileSync(garbage, Buffer.from('this is not a zip file at all', 'utf8'));
    const read = BundleCodec.readFiles(garbage);
    assert.equal(read.ok, false);
    assert.match(read.ok ? '' : read.reason, /zip|ohb|条目/u);

    const empty = join(dir, 'empty.ohb');
    writeFileSync(empty, Buffer.alloc(0));
    const readEmpty = BundleCodec.readFiles(empty);
    assert.equal(readEmpty.ok, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('读不到的路径：可读原因（不抛裸异常）', () => {
  const read = BundleCodec.readFiles(join(tmpdir(), 'attestkern-does-not-exist', 'x.ohb'));
  assert.equal(read.ok, false);
  assert.match(read.ok ? '' : read.reason, /无法读取/u);
});

test('同一路径的两个读取器使用各自的字节来源，清单读取只取一次字节', () => {
  const bytes = Zip.zipStore([{ name: BUNDLE_MANIFEST_ENTRY, data: Buffer.from('{"name":"demo"}') }]);
  const original = Buffer.from(bytes);
  const seen: string[] = [];
  const good = new BundleReader((path) => {
    seen.push(path);
    return bytes;
  });
  const bad = new BundleReader(() => Buffer.alloc(0));
  assert.deepEqual(good.readManifestJson('demo.ohb'), { ok: true, json: { name: 'demo' } });
  assert.deepEqual(seen, ['demo.ohb']);
  assert.equal(bad.readManifestJson('demo.ohb').ok, false);
  assert.deepEqual(good.readFiles('demo.ohb'), BundleDecoder.decode(original));
  assert.deepEqual(bytes, original);
});
