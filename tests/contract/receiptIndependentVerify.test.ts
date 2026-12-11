/**
 * 复核器独立性 / 内核与 CLI 一致性（F-25 的可执行证据）：
 *  - `scripts/verifyReceipts.ts` 的链/JCS 校验是独立实现（不 import 内核路径）；
 *  - 同一份「已签名未锚定」包，内核 `AuditPacks.verify` 与 CLI 的 `ok` 必须一致；
 *  - 篡改前驱哈希后两者都判红（exit 1 / ok:false），且问题码可定位。
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';

import { AuditPacks, ReceiptChain } from '../../src/index.ts';
import type { AuditPack } from '../../src/index.ts';

const CLI = fileURLToPath(new URL('../../scripts/verifyReceipts.ts', import.meta.url));

const action = (n: number) => ({
  kind: 'tool_call' as const,
  toolName: 'probe',
  argsDigest: `digest-${String(n)}`,
  ok: true,
});

const runCli = (path: string): { readonly status: number | null; readonly json: Record<string, unknown> } => {
  const result = spawnSync(process.execPath, [CLI, path], { encoding: 'utf8' });
  const parsed = JSON.parse(result.stdout) as Record<string, unknown>;
  return { status: result.status, json: parsed };
};

const packOf = async (tamper: boolean): Promise<{ pack: AuditPack; path: string; dir: string }> => {
  const chain = new ReceiptChain({ issuerId: 'issuer-indep' });
  await chain.append({ sessionId: 's', action: action(1) });
  await chain.append({ sessionId: 's', action: action(2) });
  const receipts = chain.export();
  const tampered = tamper
    ? receipts.map((receipt, index) =>
        index === 1
          ? { ...receipt, payload: { ...receipt.payload, previousReceiptHash: 'f'.repeat(64) } }
          : receipt,
      )
    : receipts;
  const pack: AuditPack = {
    issuerId: 'issuer-indep',
    exportedAt: '2026-12-05T00:00:00Z',
    receipts: tampered,
  };
  const dir = await mkdtemp(join(tmpdir(), 'attestkern-indep-'));
  const path = join(dir, 'pack.json');
  await writeFile(path, `${JSON.stringify(pack)}\n`, 'utf8');
  return { pack, path, dir };
};

test('内核与独立 CLI 对未锚定包的 ok 一致（compliant 才是合规）', async () => {
  const { pack, path, dir } = await packOf(false);
  try {
    const kernel = AuditPacks.verify(pack);
    const cli = runCli(path);
    assert.equal(kernel.ok, true);
    assert.equal(kernel.compliant, false);
    assert.equal(cli.json['ok'], true, `CLI 应与内核一致：${JSON.stringify(cli.json)}`);
    assert.equal(cli.json['compliant'], false);
    assert.equal(cli.status, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('篡改前驱哈希：内核与独立 CLI 都判红', async () => {
  const { pack, path, dir } = await packOf(true);
  try {
    const kernel = AuditPacks.verify(pack);
    assert.equal(kernel.ok, false);
    assert.ok(kernel.problems.some((problem) => problem.code === 'CHAIN_BREAK'));
    const cli = runCli(path);
    assert.equal(cli.json['ok'], false, `CLI 必须判红：${JSON.stringify(cli.json)}`);
    assert.equal(cli.status, 1);
    const problems = cli.json['problems'] as readonly { code: string }[];
    assert.ok(problems.some((problem) => problem.code === 'CHAIN_BREAK'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
