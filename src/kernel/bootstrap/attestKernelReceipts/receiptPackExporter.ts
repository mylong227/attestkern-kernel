import { join } from 'node:path';
import type { AuditPack } from '../../../contracts/ports/receipts/auditPack.ts';
import type { ReceiptChain } from '../../receipts/receiptChain.ts';
import type { ActionReceiptRecorder } from '../attestKernelEventPorts/actionReceiptRecorder.ts';
import type { AttestKernelReceiptBundle } from '../attestKernelTypes/attestKernelReceiptBundle.ts';
import { AuditArtifacts } from '../auditArtifacts.ts';

/** 先等待回执落账，再按顺序输出同一签发方的包、信任材料和可选签名摘要。 */
export class ReceiptPackExporter {
  private readonly artifacts: AuditArtifacts;

  public constructor(artifacts: AuditArtifacts = new AuditArtifacts()) {
    this.artifacts = artifacts;
  }

  public pack(issuerId: string, chain: ReceiptChain): AuditPack {
    return { issuerId, exportedAt: this.artifacts.now().toISOString(), receipts: chain.export() };
  }

  public async write(input: {
    readonly workspaceRoot: string;
    readonly issuerId: string;
    readonly chain: ReceiptChain;
    readonly recorder: ActionReceiptRecorder;
    readonly signed: boolean;
    readonly trustStore: () => Readonly<Record<string, string>>;
  }, directory?: string): Promise<AttestKernelReceiptBundle> {
    await input.recorder.flush();
    const target = await this.artifacts.directory(input.workspaceRoot, input.issuerId, { directory, suffix: '' });
    const packPath = join(target, 'pack.json');
    const trustPath = join(target, 'trust.json');
    await this.artifacts.json(packPath, this.pack(input.issuerId, input.chain));
    await this.artifacts.json(trustPath, input.trustStore());
    const paths = { directory: target, packPath, trustPath };
    if (!input.signed) return paths;
    const summary = await input.chain.signSummary();
    const summaryPath = join(target, 'summary.json');
    await this.artifacts.json(summaryPath, summary);
    return { ...paths, summaryPath };
  }
}
