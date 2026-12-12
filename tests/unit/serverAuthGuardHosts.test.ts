/**
 * 服务端 Host 白名单归一（R4/p06-4）。
 *
 * 缺陷形态：`bindHostAllowList('fd00::5')` 返回裸 `fd00::5`，而头部 `Host: [fd00::5]:8080`
 * 经 WHATWG URL 取到的 hostname 是 `[fd00::5]`（保留方括号）⇒ 白名单恒不命中，具体 IPv6
 * 绑定下服务对所有请求 401；而「让它工作」的唯一办法是把 Host 防线换成通配绑定。
 *
 * 修复口径：比较面一律用裸主机名（`normalizeHost`），加括号只发生在展示层
 * （`bracketedHost` 生成的 url/host）。
 */
import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import { test } from 'vitest';

import { ServerAuthGuard } from '../../src/kernel/security/serverAuthGuard.ts';

const requestOf = (host: string | undefined, extra: Record<string, string> = {}): IncomingMessage =>
  ({
    url: '/api/sessions',
    headers: { ...(host === undefined ? {} : { host }), ...extra },
  }) as unknown as IncomingMessage;

test('R4/p06-4：具体 IPv6 绑定地址的 Host 白名单必须命中带方括号的 Host 头', () => {
  const guard = new ServerAuthGuard(undefined, [], ServerAuthGuard.bindHostAllowList('fd00::5'));
  assert.equal(
    guard.verify(requestOf('[fd00::5]:8080')),
    true,
    'Host: [fd00::5]:8080 必须放行（旧实现此处恒 401）',
  );
  assert.equal(
    guard.verify(requestOf('[FD00::5]:8080')),
    true,
    '大小写归一后仍命中',
  );
  assert.equal(guard.verify(requestOf('evil.example')), false, 'DNS rebinding 防线不得被放宽');
  assert.equal(guard.verify(requestOf('[fd00::6]:8080')), false, '其它 IPv6 地址不在白名单');
});

test('R4/p06-4：回环 IPv6（带/不带方括号）都判回环', () => {
  assert.equal(ServerAuthGuard.isLoopback('::1'), true);
  assert.equal(ServerAuthGuard.isLoopback('[::1]'), true);
  assert.equal(ServerAuthGuard.isLoopback(' [::1] '), true);
  assert.equal(ServerAuthGuard.isLoopback('fd00::5'), false);
});

test('R4/p06-4：通配绑定的白名单仍是「全放行」', () => {
  assert.deepEqual(ServerAuthGuard.bindHostAllowList('0.0.0.0'), ['*']);
  assert.deepEqual(ServerAuthGuard.bindHostAllowList('::'), ['*']);
  assert.deepEqual(ServerAuthGuard.bindHostAllowList('[::]'), ['*'], '带括号的通配写法同样归一');
});

test('R4/p06-4：展示层加括号、比较层去括号（同一函数族）', () => {
  assert.equal(ServerAuthGuard.normalizeHost('[fd00::5]'), 'fd00::5');
  assert.equal(ServerAuthGuard.normalizeHost(' FD00::5 '), 'fd00::5');
  assert.equal(ServerAuthGuard.bracketedHost('fd00::5'), '[fd00::5]');
  assert.equal(ServerAuthGuard.bracketedHost('[fd00::5]'), '[fd00::5]', '幂等');
  assert.equal(ServerAuthGuard.bracketedHost('127.0.0.1'), '127.0.0.1');
  assert.equal(ServerAuthGuard.bracketedHost('localhost'), 'localhost');
  // 展示形态可直接进 URL（旧实现 `http://::1:port` 会让 new URL 抛 ERR_INVALID_URL）。
  assert.equal(new URL(`http://${ServerAuthGuard.bracketedHost('::1')}:8080/health`).hostname, '[::1]');
});

test('R4/p06-4：带令牌时 IPv6 回环 Host + Bearer 同时放行', () => {
  const guard = new ServerAuthGuard('secret', [], ServerAuthGuard.bindHostAllowList('::1'));
  assert.equal(guard.verify(requestOf('[::1]:8080')), false, '无令牌仍拒');
  assert.equal(
    guard.verify(requestOf('[::1]:8080', { authorization: 'Bearer secret' })),
    true,
  );
});

test('R4/p06-4：显式白名单条目也按裸主机名归一', () => {
  const guard = new ServerAuthGuard(undefined, [], ['[fd00::9]']);
  assert.equal(guard.verify(requestOf('[fd00::9]:9000')), true);
});
