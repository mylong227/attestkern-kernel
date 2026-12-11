/**
 * `scripts/verifyBundle.ts` 的 CLI 级回归（2026-11-10 机检收尾）。
 *
 * 旧防护只有静态门禁 + 人工复核：分片名路径穿越、坏输入这类问题只有真正执行 CLI
 * 才能证明被拦住。本文件 spawn 真脚本，钉住：
 *  A. 合法审计包 ⇒ exit 0；
 *  B. manifest 分片名带 `../` ⇒ exit 2（不得读取目录外文件）；
 *  C. 非法 JSON ⇒ exit 2。
 *
 * 依赖 `dist/receipts.js`（与 `verifyReceiptsCli` 同型）；`npm run verify` 先 build。
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';

import { AuditBundles, ReceiptChain } from '../../src/receipts.ts';
import type { SessionEvent } from '../../src/index.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const SCRIPT = join(ROOT, 'scripts/verifyBundle.ts');

/** 跑 CLI，返回退出码与 stderr（不抛）。 */
const runCli = (args: readonly string[]): { code: number; stderr: string; stdout: string } => {
  try {
    const stdout = execFileSync(process.execPath, [SCRIPT, ...args], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { code: 0, stderr: '', stdout };
  } catch (error) {
    const failure = error as { status?: number; stderr?: string; stdout?: string };
    return { code: failure.status ?? 1, stderr: failure.stderr ?? '', stdout: failure.stdout ?? '' };
  }
};

test('verifyBundle CLI：合法审计包 exit 0；路径穿越分片 exit 2；坏 JSON exit 2', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'attestkern-verify-bundle-'));
  try {
    const chain = new ReceiptChain({ issuerId: 'cli-issuer' });
    const events: SessionEvent[] = [
      {
        id: 'ev-1',
        type: 'system',
        sessionId: 's',
        timestamp: '2026-11-10T00:00:00.000Z',
        seq: 1,
        payload: { content: 'hello' },
      },
    ];
    await chain.append({
      sessionId: 's',
      action: { kind: 'tool_call', toolName: 'nop', argsDigest: 'd-1', ok: true },
    });
    await chain.append({
      sessionId: 's',
      action: { kind: 'tool_call', toolName: 'nop', argsDigest: 'd-2', ok: true },
    });
    const receipts = chain.export();
    // 合法路径必须用真实构建器产出的 bundle（CLI 复核的是 AuditBundle 形状）。
    const bundle = AuditBundles.build({
      runs: [{ events, receipts }],
      receipts,
      exportedAt: '2026-11-10T00:00:00.000Z',
    });
    const packPath = join(dir, 'pack.json');
    writeFileSync(packPath, JSON.stringify(bundle), 'utf8');
    const ok = runCli([packPath]);
    assert.equal(ok.code, 0, `合法包应通过：${ok.stderr}`);

    const secretPath = join(dir, 'secret.json');
    writeFileSync(secretPath, JSON.stringify({ secret: 'do-not-read' }), 'utf8');
    const manifestPath = join(dir, 'manifest.json');
    writeFileSync(
      manifestPath,
      JSON.stringify({
        kind: 'audit-delivery',
        parts: [{ name: '../secret.json' }],
      }),
      'utf8',
    );
    const traversal = runCli([manifestPath]);
    assert.equal(traversal.code, 2, '路径穿越分片必须被拒绝（exit 2）');
    assert.match(traversal.stderr, /分片名非法/u);

    const brokenPath = join(dir, 'broken.json');
    writeFileSync(brokenPath, '{not-json', 'utf8');
    assert.equal(runCli([brokenPath]).code, 2, '坏 JSON 必须 exit 2');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
