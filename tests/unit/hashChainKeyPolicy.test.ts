/**
 * 哈希链 HMAC key 语义判据（2026-11-08 审计 P3）。
 *
 * 缺陷回顾：`key === ''` 与 `undefined` 被同等对待——运维把「没配到密钥」的空环境变量
 * 传进来时，链**静默**退回无密钥完整性检测（任何拿到日志的人都能重算整链）。
 *
 * 判据：
 *  1. `undefined` = 显式不启用（无噪音、与既有 golden 哈希一致）；
 *  2. `''` = 仍按禁用计算（哈希与 undefined 相同，不破坏已落盘链），但**每次进程告警一次**；
 *  3. 非空 key ⇒ 真 HMAC，与无密钥哈希不同。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { HashChain } from '../../src/kernel/receipts/hashChain.ts';
import { Logger, log } from '../../src/kernel/util/logger.ts';

test("hash：'' 按禁用计算但只告警一次；undefined 无噪音；非空 key 走 HMAC", () => {
  const warnings: string[] = [];
  /** 告警条数（函数取值，避免 TS 把 `warnings.length` 窄化成字面量）。 */
  const warnedCount = (): number => warnings.length;
  const originalWarn = log.warn;
  log.warn = (msg: string): void => {
    warnings.push(msg);
  };
  try {
    const sep = '\u0000';
    const noKey = HashChain.hash('0'.repeat(64), '{"a":1}', sep);
    // undefined：显式不启用 —— 无告警、与旧行为逐字节一致（裸 SHA-256）。
    assert.equal(HashChain.hash('0'.repeat(64), '{"a":1}', sep, undefined), noKey);
    assert.equal(warnedCount(), 0, 'undefined 不应产生噪音');

    // 空串：仍然按禁用计算（哈希不变，已落盘链可验证），但必须留痕——且只留一次。
    assert.equal(HashChain.hash('0'.repeat(64), '{"a":1}', sep, ''), noKey);
    assert.equal(HashChain.hash('0'.repeat(64), '{"a":1}', sep, ''), noKey);
    assert.deepEqual(warnings, ['audit.hash_chain.empty_hmac_key'], '空串 key 应且只应告警一次');

    // 非空 key：真 HMAC，与裸 SHA-256 不同，且同 key 可复算。
    const keyed = HashChain.hash('0'.repeat(64), '{"a":1}', sep, 'k-1');
    assert.notEqual(keyed, noKey);
    assert.equal(keyed, HashChain.hash('0'.repeat(64), '{"a":1}', sep, 'k-1'));
    assert.equal(warnedCount(), 1, '非空 key 不应再告警');
  } finally {
    log.warn = originalWarn;
  }
});

test('相同告警在每个日志实例中各输出一次', () => {
  const first: string[] = [];
  const second: string[] = [];
  const a = new Logger('warn', (line) => first.push(line));
  const b = new Logger('warn', (line) => second.push(line));
  const event = { message: 'audit.hash_chain.empty_hmac_key', fields: { note: 'empty' } };
  a.warnOnce(event);
  a.warnOnce(event);
  b.warnOnce(event);
  assert.equal(first.length, 1);
  assert.equal(second.length, 1);
  assert.match(first[0]!, /empty_hmac_key/u);
});
