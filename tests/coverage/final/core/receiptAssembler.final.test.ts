/**
 * 最终收口（bootstrap 域）：`ReceiptAssembler` 的签名句柄全函数面与锚定分支。
 *
 * 覆盖目标：`anchor` 注入分支（`chain` 收到锚定器）、句柄上每个闭包
 * （`flush` / `pack` / `signSummary` / `trustStore` / `exportBundle`）都真实执行一次，
 * 并验证已签名导出的三件套含 `summary.json`。
 *
 * 临时目录前缀 `attestkern-final-a-`，用例结束即清理。
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdir, writeFile } from 'node:fs/promises';
import { test } from 'vitest';

import { AuditArtifacts } from '../../../../src/kernel/bootstrap/auditArtifacts.ts';
import { ReceiptPackExporter } from '../../../../src/kernel/bootstrap/attestKernelReceipts/receiptPackExporter.ts';
import { ReceiptAssembler } from '../../../../src/kernel/bootstrap/attestKernelReceipts/receiptAssembler.ts';
import type { AnchorPort } from '../../../../src/contracts/ports/receipts/anchorPort.ts';
import type { AttestKernelReceiptBundle } from '../../../../src/kernel/bootstrap/attestKernelTypes/attestKernelReceiptBundle.ts';

test('ReceiptAssembler：anchor 注入 + 已签名句柄全函数面（含 summary.json 导出）', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-final-a-receipts-'));
  try {
    const anchor: AnchorPort = {
      anchor: async (_payloadHash: string) => [],
    };
    const now = new Date('2026-05-01T00:00:00Z');
    const exporter = new ReceiptPackExporter(new AuditArtifacts(() => now));
    const built = await new ReceiptAssembler(undefined, exporter).build({ issuerId: 'final-a', anchor }, root);
    assert.equal(built.handle.anchored, true);
    assert.equal(built.handle.signed, true);
    assert.equal(built.handle.persisted, false);
    assert.equal(built.handle.certificates, false);
    assert.equal(built.handle.issuerId, 'final-a');

    await built.handle.flush();
    const pack = built.handle.pack();
    assert.equal(pack.issuerId, 'final-a');
    assert.equal(pack.exportedAt, now.toISOString());
    assert.equal(pack.receipts.length, 0);

    const trust = built.handle.trustStore();
    assert.equal(Object.keys(trust).length, 1, '自签场景信任根必须带 kid → SPKI');

    const summary = await built.handle.signSummary();
    assert.equal(summary.summary.receiptCount, 0);
    assert.ok(summary.signature.value.length > 0);

    const bundle: AttestKernelReceiptBundle = await built.handle.exportBundle(
      join(root, 'audit-out'),
    );
    assert.ok(bundle.summaryPath !== undefined, '已签名导出必须带 summary.json');
    assert.equal(readFileSync(bundle.packPath, 'utf8'), `${JSON.stringify(pack, null, 2)}\n`);
    const packFile = JSON.parse(readFileSync(bundle.packPath, 'utf8')) as { issuerId: string };
    assert.equal(packFile.issuerId, 'final-a');
    const summaryFile = JSON.parse(readFileSync(bundle.summaryPath ?? '', 'utf8')) as {
      summary: { receiptCount: number };
    };
    assert.equal(summaryFile.summary.receiptCount, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('导出写入失败向上传播，后续信任文件和摘要不再写入', async () => {
  const root = mkdtempSync(join(tmpdir(), 'attestkern-export-failure-'));
  const writes: string[] = [];
  try {
    const files = {
      mkdir,
      writeFile: async (...args: Parameters<typeof writeFile>): Promise<void> => {
        writes.push(String(args[0]));
        throw new RangeError('写入器拒绝');
      },
    };
    const artifacts = new AuditArtifacts(() => new Date('2026-05-01T00:00:00Z'), files);
    const assembler = new ReceiptAssembler(undefined, new ReceiptPackExporter(artifacts));
    const { handle } = await assembler.build({}, root);
    await assert.rejects(() => handle.exportBundle(root), /写入器拒绝/u);
    assert.deepEqual(writes, [join(root, 'pack.json')]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
