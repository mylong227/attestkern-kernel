/**
 * 出站 SSRF 的两个环境开关（2026-12-12 CR P2-5）。
 *
 * 旧实现用 `options.ssrf ?? 默认档` 整体替换：组合根恒注入 `{ policy }`，于是
 * `ATTESTKERN_EGRESS_ALLOW_PRIVATE` 与 `ATTESTKERN_SSRF_STRICT` 在生产路径上静默失效。
 * 本判据钉住：默认拒私网、显式放行生效、strict 恒优先。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { ENV } from '../../src/contracts/ports/config/envName.ts';
import { egressPolicy } from '../../src/kernel/security/egressPolicy.ts';
import { SsrfPolicy } from '../../src/kernel/security/ssrfPolicy.ts';

const policy = SsrfPolicy.resolveSsrfPolicy();
const local = 'http://127.0.0.1:11434/v1/chat';

test('默认档拒绝私网（web_fetch 的地板）', () => {
  const verdict = egressPolicy.check(local, { env: {}, ssrf: { policy } });
  assert.equal(verdict.blocked, true);
});

test('ATTESTKERN_EGRESS_ALLOW_PRIVATE=1 在注入策略表后仍然生效', () => {
  const verdict = egressPolicy.check(local, {
    env: { [ENV.egressAllowPrivate]: '1' },
    ssrf: { policy },
  });
  assert.equal(verdict.blocked, false, verdict.blocked ? verdict.reason : '');
});

test('ATTESTKERN_SSRF_STRICT=1 优先于 allow-private', () => {
  const verdict = egressPolicy.check(local, {
    env: { [ENV.egressAllowPrivate]: '1', [ENV.ssrfStrict]: '1' },
    ssrf: { policy },
  });
  assert.equal(verdict.blocked, true);
});
