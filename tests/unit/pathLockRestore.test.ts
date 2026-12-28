/**
 * CR4（R4/p16-4）：`PathLock` 接管窗口的「放回」不再用 `rename` 覆盖目标。
 *
 * CR3 已把「谁挪走陈旧锁」做成唯一裁决点（`rename`），但**放回**这一步重新引入了
 * check-then-act：POSIX 的 `rename` 会静默覆盖目标，只要第三方在我们挪走旧锁之后、放回之前
 * 新建了活锁，放回就把那把活锁删掉——双持锁换个形态又回来了。
 *
 * 现在的口径：放回前确有活锁 ⇒ 保留 claim 路径并告警（不吞活锁）；原位为空 ⇒ 用 `link`
 * （目标已存在即失败）放回，任何失败同样保留 claim 路径。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterAll, test, vi } from 'vitest';

import { PathLock } from '../../src/kernel/governance/pathLock.ts';
import { log } from '../../src/kernel/util/logger.ts';

const roots: string[] = [];

const tempRoot = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-pathlock-restore-'));
  roots.push(root);
  return root;
};

afterAll(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true });
  }
});

vi.mock('node:fs', async (load) => {
  const fs = await load<typeof import('node:fs')>();
  return { ...fs, renameSync: vi.fn(fs.renameSync) };
});

/** 锁判旧后、原子改名前，另一持有者替换了原文件。 */
const raceForLock = async (target: string, holder: string, replacement?: string): Promise<string> => {
  const fs = await vi.importActual<typeof import('node:fs')>('node:fs');
  const lock = new PathLock(target);
  writeFileSync(lock.lockPath, '');
  let claimed = '';
  vi.mocked(renameSync).mockImplementationOnce((from, to) => {
    writeFileSync(from, holder);
    fs.renameSync(from, to);
    claimed = String(to);
    if (replacement !== undefined) writeFileSync(from, replacement);
  });
  assert.throws(() => lock.acquire(), { name: 'PathLockHeldError' });
  assert.ok(claimed.startsWith(`${lock.lockPath}.stale-`));
  return claimed;
};

/** 接管 `log.warn` 收集事件名。 */
const captureWarnings = (): { readonly events: string[]; readonly restore: () => void } => {
  const events: string[] = [];
  const original = log.warn;
  log.warn = (msg: string): void => {
    events.push(msg);
  };
  return {
    events,
    restore: () => {
      log.warn = original;
    },
  };
};

test('CR4/p16-4：放回时原位已有活锁 ⇒ 保留 claim 路径并告警，绝不覆盖活锁', async () => {
  const root = tempRoot();
  const target = join(root, 'ledger.jsonl');
  const lockPath = `${target}.lock`;
  const holder = JSON.stringify({ pid: 1, host: 'moved', at: 'old' });
  const liveHolder = JSON.stringify({ pid: 2, host: 'live', at: 'live-at' });
  let claimed: string;

  const warnings = captureWarnings();
  try {
    claimed = await raceForLock(target, holder, liveHolder);
  } finally {
    warnings.restore();
  }
  const live = JSON.parse(readFileSync(lockPath, 'utf8')) as { readonly at?: string };
  assert.equal(live.at, 'live-at', '活锁必须原样保留');
  assert.ok(
    readdirSync(root).includes(basename(claimed)),
    'claim 文件必须保留（不删证据）',
  );
  assert.ok(warnings.events.includes('pathlock.claim.restore_conflict'), warnings.events.join(','));
});

test('CR4/p16-4：原位为空 ⇒ 放回成功（内容一致）且 claim 路径被清理', async () => {
  const root = tempRoot();
  const target = join(root, 'ledger.jsonl');
  const lockPath = `${target}.lock`;
  let claimed: string;
  const holder = `${JSON.stringify({ pid: 3, host: 'moved', at: 'moved-at' })}\n`;

  const warnings = captureWarnings();
  try {
    claimed = await raceForLock(target, holder);
  } finally {
    warnings.restore();
  }
  assert.equal(readFileSync(lockPath, 'utf8'), holder, '放回的内容必须与被挪走的一致');
  assert.equal(readdirSync(root).includes(basename(claimed)), false);
  assert.deepEqual(warnings.events, []);
});
