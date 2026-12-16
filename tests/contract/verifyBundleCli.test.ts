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
import { generateKeyPairSync, sign as signSync } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'vitest';

import { AuditBundles, EvidenceEnvelopeBuilder, ReceiptChain } from '../../src/receipts.ts';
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

    const keyPair = generateKeyPairSync('ed25519');
    const spki = keyPair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    const evidence = EvidenceEnvelopeBuilder.seal({
      statement: {
        _type: 'https://in-toto.io/Statement/v1',
        subject: [{ name: 'cli:bundle', digest: { sha256: 'c'.repeat(64) } }],
        predicateType: 'https://attestkern.dev/evidence/cli/v1',
        predicate: { ok: true },
      },
      payloadType: 'application/vnd.in-toto+json',
      signerId: 'external-signer',
      sign: (bytes) => signSync(null, bytes, keyPair.privateKey),
      anchors: [{ kind: 'rekor', value: 'proof', anchoredAt: '2026-12-16T00:00:00Z' }],
    });
    assert.ok(evidence);
    const evidenceBundle = AuditBundles.build({
      runs: [{ events, receipts }],
      receipts,
      evidence,
      exportedAt: '2026-12-16T00:00:00.000Z',
    });
    const evidencePath = join(dir, 'evidence-pack.json');
    writeFileSync(evidencePath, JSON.stringify(evidenceBundle), 'utf8');
    const standaloneEvidencePath = join(dir, 'evidence.json');
    writeFileSync(standaloneEvidencePath, JSON.stringify(evidence), 'utf8');
    const withoutVerifier = runCli([evidencePath]);
    assert.equal(withoutVerifier.code, 1);
    assert.match(withoutVerifier.stderr, /EVIDENCE_INVALID/u);
    const standaloneWithoutVerifier = runCli([standaloneEvidencePath]);
    assert.equal(standaloneWithoutVerifier.code, 1);
    assert.match(standaloneWithoutVerifier.stderr, /EVIDENCE_VERIFIER_MISSING/u);

    const verifierPath = join(dir, 'evidence-verifier.mjs');
    writeFileSync(
      verifierPath,
      [
        "import { createPublicKey, verify } from 'node:crypto';",
        `const key = createPublicKey({ key: Buffer.from('${spki}', 'base64'), format: 'der', type: 'spki' });`,
        'export default {',
        "  policy: { requireAnchor: true, trustedSigners: ['external-signer'] },",
        '  verifySignature(signerId, bytes, signature) {',
        "    return signerId === 'external-signer' && verify(null, bytes, key, signature);",
        '  },',
        '  verifyAnchor(anchor, payloadHash) {',
        "    return anchor.kind === 'rekor' && anchor.value === 'proof' && /^[a-f0-9]{64}$/u.test(payloadHash);",
        '  },',
        '};',
        '',
      ].join('\n'),
      'utf8',
    );
    const withVerifier = runCli([evidencePath, `--evidence-verifier=${verifierPath}`]);
    assert.equal(withVerifier.code, 0, withVerifier.stderr);
    const standaloneWithVerifier = runCli([standaloneEvidencePath, `--evidence-verifier=${verifierPath}`]);
    assert.equal(standaloneWithVerifier.code, 0, standaloneWithVerifier.stderr);

    const badVerifierPath = join(dir, 'bad-verifier.mjs');
    writeFileSync(badVerifierPath, 'export default {};\n', 'utf8');
    const badVerifier = runCli([evidencePath, `--evidence-verifier=${badVerifierPath}`]);
    assert.equal(badVerifier.code, 2);
    assert.match(badVerifier.stderr, /模块形状非法/u);

    const badTrustPath = join(dir, 'bad-trust.json');
    writeFileSync(badTrustPath, '[]', 'utf8');
    const badTrust = runCli([packPath, badTrustPath]);
    assert.equal(badTrust.code, 2);
    assert.match(badTrust.stderr, /信任根文件形状非法/u);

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
