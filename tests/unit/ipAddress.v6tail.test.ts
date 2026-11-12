/**
 * IPv6 点尾八进制绕过（M52 安全边界）：`::ffff:0177.0.0.1` 按十进制读是 177.0.0.1（公网放行），
 * 真解析器按 inet_aton 语义是 127.0.0.1——与 ipv4ToInt 2026-11-11 的同类修复口径一致。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { IpAddress } from '../../src/kernel/util/ipAddress.ts';

test('expandTrailingIpv4：前导零八进制形组一律拒绝展开（原样返回）', () => {
  assert.equal(IpAddress.expandTrailingIpv4('::ffff:0177.0.0.1'), '::ffff:0177.0.0.1');
  assert.equal(IpAddress.expandTrailingIpv4('::ffff:127.000.000.001'), '::ffff:127.000.000.001');
  assert.equal(IpAddress.expandTrailingIpv4('64:ff9b::0177.000.000.001'), '64:ff9b::0177.000.000.001');
});

test('expandTrailingIpv4：合法十进制点尾照常展开；单前导零组按十进制（"0"）放行', () => {
  assert.equal(IpAddress.expandTrailingIpv4('::ffff:169.254.169.254'), '::ffff:a9fe:a9fe');
  assert.equal(IpAddress.expandTrailingIpv4('::ffff:127.0.0.1'), '::ffff:7f00:1');
  // "0" 是单个字符：无前导零歧义。
  assert.equal(IpAddress.expandTrailingIpv4('::ffff:0.0.0.0'), '::ffff:0:0');
});

test('isPrivateIpv6：0177 形点尾端到端 fail-closed（不再判成 177.0.0.1 放行）', () => {
  // 修复链：0177 形拒绝展开 ⇒ 嵌入式提取失败 ⇒ parseIpv6Groups 不可解析 ⇒ fail-closed true。
  // 修复前：expandTrailingIpv4 把它当 177.0.0.1 展开 ⇒ isPrivateIpv4(177.0.0.1) = 公网放行。
  assert.equal(IpAddress.isPrivateIpv6('::ffff:0177.0.0.1', []), true);
  // 对照：合法十进制点尾正常提取（177.0.0.1 公网 → false，空 cidrs 下）。
  assert.equal(IpAddress.isPrivateIpv6('::ffff:169.254.169.254', []), false);
});
