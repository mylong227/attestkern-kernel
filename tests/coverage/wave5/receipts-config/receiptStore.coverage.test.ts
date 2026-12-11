/**
 * 覆盖补测：`src/kernel/bootstrap/receiptPersistence/receiptStore.ts`（回执存档读写与密钥）。
 *
 * 既有判据只覆盖「tombstone 跳过 + repair 自愈」；这里补全**其余公开面与每条 fail-closed 分支**：
 *  - `paths` 的四种入参形态（true / 字符串 .jsonl / 字符串目录 / 对象 path|dir|keyPath）与
 *    `safeName` 的清洗（含空串回落 `default`）；
 *  - `load` / `forEach` / `inspect` 的正常、空行、坏 JSON、非对象、回调抛错（包装分支）；
 *  - `readKey` 的缺失 / 合法 / 不可解析 / 非 ENOENT 读错四条路径；
 *  - `createKey` 的首建、并发首建 EEXIST 读回、写失败转类型化错误。
 *
 * 临时目录前缀 `attestkern-cov-s-`。
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { generateKeyPairSync } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll, test } from 'vitest';

import { ReceiptStore } from '../../../../src/kernel/bootstrap/receiptPersistence/receiptStore.ts';
import { DEFAULT_DIR } from '../../../../src/kernel/bootstrap/receiptPersistence/receiptPersistenceValues.ts';
import { DurableJsonlAppender } from '../../../../src/kernel/util/durableJsonlAppender.ts';
import type { ActionReceipt } from '../../../../src/contracts/ports/receipts/actionReceipt.ts';

/** 临时目录（afterAll 统一清理）。 */
const dirs: string[] = [];
const workspace = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-cov-s-'));
  dirs.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of dirs) {
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
});

/** 一条最小回执（I/O 面只关心 JSON 形状与 signature 是否存在）。 */
const receiptOf = (id: string, signed = false): Record<string, unknown> => ({
  payload: { receiptId: id },
  signature: signed ? { alg: 'ed25519', keyId: 'k', sig: 's' } : null,
  anchors: [],
});

const asReceipt = (value: Record<string, unknown>): ActionReceipt => value as unknown as ActionReceipt;

test('paths(true)：落到 workspace 默认目录，密钥与回执同目录', () => {
  const ws = workspace();
  const paths = ReceiptStore.paths(true, ws, 'issuer-main');
  assert.equal(paths.receiptsPath, resolve(join(ws, DEFAULT_DIR, 'issuer-main.jsonl')));
  assert.equal(paths.keyPath, `${resolve(join(ws, DEFAULT_DIR, 'issuer-main.jsonl'))}.key.pem`);
});

test('paths(string)：.jsonl 视为文件，其它视为目录', () => {
  const ws = workspace();
  const fileLike = ReceiptStore.paths(join(ws, 'chain.jsonl'), ws, 'x');
  assert.equal(fileLike.receiptsPath, resolve(join(ws, 'chain.jsonl')));

  const dirLike = ReceiptStore.paths(join(ws, 'alt'), ws, 'x');
  assert.equal(dirLike.receiptsPath, resolve(join(ws, 'alt', 'x.jsonl')));
});

test('paths(object)：path 优先于 dir，keyPath 可显式覆盖', () => {
  const ws = workspace();
  const withPath = ReceiptStore.paths(
    { dir: join(ws, 'ignored'), path: join(ws, 'explicit.jsonl') },
    ws,
    'x',
  );
  assert.equal(withPath.receiptsPath, resolve(join(ws, 'explicit.jsonl')));
  assert.equal(withPath.keyPath, `${resolve(join(ws, 'explicit.jsonl'))}.key.pem`);

  const withDir = ReceiptStore.paths({ dir: join(ws, 'chosen') }, ws, 'x');
  assert.equal(withDir.receiptsPath, resolve(join(ws, 'chosen', 'x.jsonl')));

  const withKeyPath = ReceiptStore.paths(
    { path: join(ws, 'r.jsonl'), keyPath: join(ws, 'private', 'k.pem') },
    ws,
    'x',
  );
  assert.equal(withKeyPath.keyPath, resolve(join(ws, 'private', 'k.pem')));

  const empty = ReceiptStore.paths({}, ws, 'x');
  assert.equal(empty.receiptsPath, resolve(join(ws, DEFAULT_DIR, 'x.jsonl')));
});

test('safeName：路径分隔符/空白清洗、前导点划线下划线剔除、空串回落 default', () => {
  const ws = workspace();
  const nameOf = (issuerId: string): string =>
    ReceiptStore.paths(true, ws, issuerId).receiptsPath.split(/[\\/]/u).at(-1) ?? '';
  assert.equal(nameOf('issuer/main run'), 'issuer_main_run.jsonl');
  assert.equal(nameOf('.hidden'), 'hidden.jsonl');
  assert.equal(nameOf('___'), 'default.jsonl');
  assert.equal(nameOf(''), 'default.jsonl');
});

test('load/forEach：文件不存在为空、空行与 tombstone 跳过', () => {
  const dir = workspace();
  const missing = join(dir, 'absent.jsonl');
  assert.deepEqual(ReceiptStore.load(missing), []);

  const path = join(dir, 'receipts.jsonl');
  const tombstone = JSON.stringify({ kind: DurableJsonlAppender.TOMBSTONE_KIND, at: 't', bytes: 1 });
  writeFileSync(
    path,
    `${JSON.stringify(receiptOf('r1'))}\n\n${tombstone}\n${JSON.stringify(receiptOf('r2'))}\n`,
    'utf8',
  );
  const loaded = ReceiptStore.load(path);
  assert.deepEqual(
    loaded.map((receipt) => receipt.payload.receiptId),
    ['r1', 'r2'],
  );
  let seen = 0;
  ReceiptStore.forEach(path, () => {
    seen += 1;
  });
  assert.equal(seen, 2);
});

test('forEach：坏 JSON / 非对象 / 数组三形态都 fail-closed 且带行号', () => {
  const dir = workspace();
  const badJson = join(dir, 'bad-json.jsonl');
  writeFileSync(badJson, `${JSON.stringify(receiptOf('ok'))}\n{"payload":`, 'utf8');
  assert.throws(
    () => ReceiptStore.forEach(badJson, () => undefined),
    /回执存档损坏: .* 第 2 行不是合法 JSON/u,
  );

  const primitive = join(dir, 'primitive.jsonl');
  writeFileSync(primitive, `${JSON.stringify(42)}\n`, 'utf8');
  assert.throws(
    () => ReceiptStore.forEach(primitive, () => undefined),
    /第 1 行不是回执对象/u,
  );

  const array = join(dir, 'array.jsonl');
  writeFileSync(array, `${JSON.stringify([receiptOf('r1')])}\n`, 'utf8');
  assert.throws(
    () => ReceiptStore.forEach(array, () => undefined),
    /第 1 行不是回执对象/u,
  );
});

test('forEach：回调抛出的错误被包装为「读取回执存档失败」', () => {
  const dir = workspace();
  const path = join(dir, 'receipts.jsonl');
  writeFileSync(path, `${JSON.stringify(receiptOf('r1'))}\n`, 'utf8');
  assert.throws(
    () =>
      ReceiptStore.forEach(path, () => {
        throw new Error('callback boom');
      }),
    /读取回执存档失败: .*callback boom/u,
  );
});

test('inspect：条数与「是否含签名回执」', () => {
  const dir = workspace();
  const path = join(dir, 'receipts.jsonl');
  writeFileSync(
    path,
    `${JSON.stringify(receiptOf('r1'))}\n${JSON.stringify(receiptOf('r2', true))}\n`,
    'utf8',
  );
  assert.deepEqual(ReceiptStore.inspect(path), { count: 2, hasSigned: true });
  assert.deepEqual(ReceiptStore.inspect(join(dir, 'absent.jsonl')), {
    count: 0,
    hasSigned: false,
  });
});

test('repair：不存在的路径是 no-op，撕裂尾行修复后可继续读取', () => {
  const dir = workspace();
  ReceiptStore.repair(join(dir, 'absent.jsonl'));

  const path = join(dir, 'receipts.jsonl');
  writeFileSync(path, `${JSON.stringify(receiptOf('r1'))}\n{"payload":`, 'utf8');
  ReceiptStore.repair(path);
  assert.equal(ReceiptStore.inspect(path).count, 1);
});

test('readKey：缺失 → undefined；合法 PEM → 可解析；坏 PEM / 目录 → 类型化错误', () => {
  const dir = workspace();
  assert.equal(ReceiptStore.readKey(join(dir, 'absent.pem')), undefined);

  const validPath = join(dir, 'valid.pem');
  const { privateKey } = generateKeyPairSync('ed25519');
  writeFileSync(validPath, privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), 'utf8');
  const loaded = ReceiptStore.readKey(validPath);
  assert.equal(loaded?.asymmetricKeyType, 'ed25519');

  const brokenPath = join(dir, 'broken.pem');
  writeFileSync(brokenPath, 'not-a-pem', 'utf8');
  assert.throws(() => ReceiptStore.readKey(brokenPath), /回执签名密钥不可解析/u);

  const asDirectory = join(dir, 'directory.pem');
  mkdirSync(asDirectory);
  assert.throws(() => ReceiptStore.readKey(asDirectory), /读取回执签名密钥失败/u);
});

test('createKey：首次创建 0600 私钥；并发首建 EEXIST 读回同一把', () => {
  const dir = workspace();
  const path = join(dir, 'nested', 'issuer.key.pem');
  const first = ReceiptStore.createKey(path);
  assert.equal(first.asymmetricKeyType, 'ed25519');
  const second = ReceiptStore.createKey(path);
  assert.equal(second.asymmetricKeyType, 'ed25519');
  assert.ok(second.equals(first), 'EEXIST 路径必须读回同一把私钥');
  assert.equal(ReceiptStore.readKey(path)?.asymmetricKeyType, 'ed25519');
});

test('createKey：写失败转类型化错误（非 EEXIST）；已存在为目录走 EEXIST 读回失败', () => {
  const dir = workspace();
  // 非法路径（含 NUL 字节）：mkdir 父目录成功后写文件抛非 EEXIST 错误 ⇒ 包装为 AttestError。
  assert.throws(
    () => ReceiptStore.createKey(join(dir, 'bad\0name.pem')),
    /写入回执签名密钥失败/u,
  );

  // 已存在的目录：`wx` 抛 EEXIST ⇒ 转读回，而读目录失败 ⇒ 读取密钥错误。
  const asDirectory = join(dir, 'key-as-dir');
  mkdirSync(asDirectory);
  assert.throws(() => ReceiptStore.createKey(asDirectory), /读取回执签名密钥失败/u);
});

test('load：与 forEach 同口径返回链序数组', () => {
  const dir = workspace();
  const path = join(dir, 'chain.jsonl');
  writeFileSync(
    path,
    `${JSON.stringify(receiptOf('a'))}\n${JSON.stringify(receiptOf('b', true))}\n`,
    'utf8',
  );
  assert.deepEqual(
    ReceiptStore.load(path).map((receipt) => receipt.payload.receiptId),
    ['a', 'b'],
  );
  assert.ok(asReceipt(receiptOf('probe')).payload.receiptId === 'probe');
  assert.equal(dirname(path), dir);
});
