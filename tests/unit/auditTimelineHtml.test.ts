/**
 * 审计时间线判据（M58）：零脚本、全转义（事件正文不可信——防 HTML 注入）、
 * 会话/事件计数与包一致、回执绑定标记如实、摘要截断标记。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { AuditTimelineHtml } from '../../src/kernel/receipts/auditTimelineHtml.ts';
import type { SignedAuditBundle } from '../../src/contracts/ports/receipts/auditBundle/signedAuditBundle.ts';
import type { SessionEvent } from '../../src/contracts/ports/runtime/event/sessionEvent.ts';

const event = (seq: number, type: SessionEvent['type'], payload: unknown): SessionEvent =>
  ({ id: `e${String(seq)}`, type, sessionId: 'sess-1', timestamp: '2026-11-13T00:00:00.000Z', seq, payload }) as SessionEvent;

const bundleWith = (events: readonly SessionEvent[]): SignedAuditBundle =>
  ({
    bundle: {
      version: 1,
      exportedAt: '2026-11-13T00:00:00.000Z',
      sessions: [
        {
          sessionId: 'sess-1',
          events,
          certificate: { version: 1, sessionId: 'sess-1', eventCount: events.length, eventRoot: 'a'.repeat(64), issuedAt: '2026-11-13T00:00:00.000Z' },
          receipts: [
            {
              payload: {
                seq: 1,
                issuerId: 'iss',
                sessionId: 'sess-1',
                timestamp: '2026-11-13T00:00:00.000Z',
                previousReceiptHash: '0'.repeat(64),
                action: { kind: 'tool_call', toolName: 'shell.run', argsDigest: 'b'.repeat(64), ok: true },
              },
              signature: { alg: 'EdDSA', kid: 'k1', value: 'AA==' },
              anchors: [],
            },
          ],
        },
      ],
      receipts: [],
    },
    signature: { alg: 'EdDSA', kid: 'issuer', value: 'AA==' },
  }) as unknown as SignedAuditBundle;

test('AuditTimelineHtml：自包含结构（DOCTYPE/style 内联）+ 会话/事件计数与包一致', () => {
  const events = [
    event(1, 'user', { text: '帮我修端口' }),
    event(2, 'tool_call', { name: 'shell.run', target: 'npm test' }),
    event(3, 'tool_result', { name: 'shell.run', ok: true }),
  ];
  const html = AuditTimelineHtml.generate(bundleWith(events));
  assert.ok(html.startsWith('<!DOCTYPE html>'));
  assert.ok(html.includes('<style>'), 'styles must be inlined');
  assert.ok(!html.includes('<script'), 'zero-script discipline');
  assert.ok(html.includes('会话 sess-1'));
  for (const marker of ['#1', '#2', '#3']) {
    assert.ok(html.includes(marker), `event seq marker ${marker} must be present`);
  }
  // 回执绑定标记：seq=1 的事件有回执且签名如实标注。
  assert.ok(html.includes('回执 seq=1'));
  assert.ok(html.includes('已签名(EdDSA)'));
});

test('AuditTimelineHtml：事件正文含 HTML/脚本注入载荷 ⇒ 全部转义（零 <script 输出）', () => {
  const evil = '<script>alert("xss")</script><img src=x onerror=alert(1)>';
  const html = AuditTimelineHtml.generate(bundleWith([event(1, 'user', { text: evil })]));
  assert.ok(!html.includes('<script'), 'injected script tag must never appear verbatim');
  assert.ok(html.includes('&lt;script&gt;'), 'payload must be escaped');
  assert.ok(html.includes('&lt;img'), 'img tag must be escaped');
  // 属性注入（onerror）同样只能以转义形态存在。
  assert.ok(!html.includes('<img src=x onerror'), 'unescaped attribute injection must never appear verbatim');
});

test('AuditTimelineHtml：摘要截断（超 160 字符以 … 标记，不假装完整）', () => {
  const long = 'x'.repeat(400);
  const html = AuditTimelineHtml.generate(bundleWith([event(1, 'system', { text: long })]));
  assert.ok(html.includes('…'), 'truncation marker must be present');
  assert.ok(!html.includes('x'.repeat(300)), 'full 400-char body must not be inlined');
});

test('AuditTimelineHtml：seq 缺失事件显示 —；未知载荷形状退化为 JSON 截断', () => {
  const noSeq = { id: 'e1', type: 'system', sessionId: 'sess-1', timestamp: '2026-11-13T00:00:00.000Z', payload: { weird: 1 } } as SessionEvent;
  const html = AuditTimelineHtml.generate(bundleWith([noSeq]));
  assert.ok(html.includes('#—'), 'missing seq rendered as dash');
  assert.ok(html.includes('&quot;weird&quot;:1'), 'unknown payload falls back to JSON summary (escaped)');
});
