/**
 * 压缩证据持久化判据（alpha.21）：审计/信号随 `ATTESTKERN_COMPACTION_V1` 游标编码，
 * 旧游标兼容、坏证据 fail-soft（保摘要不丢）。
 */
import assert from 'node:assert/strict';
import { test } from 'vitest';

import { CompactionStateCodec } from '../../src/kernel/context/compaction/compactionStateCodec.ts';
import type { CompactionState } from '../../src/contracts/ports/context/compactionState.ts';

const BASE: CompactionState = {
  compactedUpTo: 12,
  headHash: 'abc123',
  summary: '## 摘要\n已改文件：a.ts',
};

const EVIDENCE: CompactionState = {
  ...BASE,
  audit: {
    ok: false,
    missing: ['未出现 a.ts'],
    checked: { editedFiles: 1, commands: 2, openTodos: 0 },
  },
  signals: {
    budgetRatio: 0.82,
    turns: 3,
    toolResultShare: 0.4,
    repetitionRate: 0,
    combinedWouldTrigger: true,
  },
};

test('alpha.21：审计/信号随游标往返（编码→解码逐字段一致）', () => {
  const encoded = CompactionStateCodec.encode(EVIDENCE);
  assert.match(encoded, /^ATTESTKERN_COMPACTION_V1 upTo=12 hash=abc123 evidence=\S+\n/u);
  const decoded = CompactionStateCodec.decode(encoded);
  assert.deepEqual(decoded, EVIDENCE);
});

test('旧游标兼容：无 evidence 字段时解码不新增字段', () => {
  const decoded = CompactionStateCodec.decode(`${'ATTESTKERN_COMPACTION_V1'} upTo=3 hash=ff\n摘要`);
  assert.deepEqual(decoded, { compactedUpTo: 3, headHash: 'ff', summary: '摘要' });
  assert.equal(decoded?.audit, undefined);
  assert.equal(decoded?.signals, undefined);
});

test('坏证据 fail-soft：摘要与游标仍可恢复（不得整段失忆）', () => {
  const decoded = CompactionStateCodec.decode(
    'ATTESTKERN_COMPACTION_V1 upTo=7 hash=aa evidence=!!!not-base64!!!\n摘要正文',
  );
  assert.equal(decoded?.compactedUpTo, 7);
  assert.equal(decoded?.summary, '摘要正文');
  assert.equal(decoded?.audit, undefined);
});

test('形状不符的证据被丢弃，不影响游标（坏字段不得冒充审计通过）', () => {
  const payload = Buffer.from(JSON.stringify({ audit: { ok: 'yes' } }), 'utf8').toString('base64url');
  const decoded = CompactionStateCodec.decode(
    `ATTESTKERN_COMPACTION_V1 upTo=9 hash=bb evidence=${payload}\n摘要`,
  );
  assert.equal(decoded?.compactedUpTo, 9);
  assert.equal(decoded?.audit, undefined);
});
