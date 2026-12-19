/**
 * 审计包复核的公开静态门面（`src/index.ts` 稳定导出）。
 *
 * 本类不含任何实现逻辑：所有复核工作委托给 {@link AuditPackVerifier} 实例服务，后者
 * 经构造注入 `ArtifactReader`，使 `verifyFile` 的 fs 边界可替换、可测试隔离。静态门面
 * 只保留行为兼容——委托方法零 I/O、零构建逻辑；需要 fake/隔离的调用方直接用实例类。
 */
import type { AuditPack, AuditPackExpectation, AuditPackVerdict } from '../../../contracts/ports/receipts/auditPack.ts';
import type { SignedReceiptSummary } from '../../../contracts/ports/receipts/receiptSummary/signedReceiptSummary.ts';
import type { Rfc3161TrustInput } from '../anchors/rfc3161Verifier.ts';
import type { AuditArchiveVerdict } from './auditArchiveVerdict.ts';
import type { TrustStore } from './trustStore.ts';
import { AuditPackVerifier } from './auditPackVerifier.ts';
import { FilesystemArtifactReader } from './filesystemArtifactReader.ts';

/** 默认共享实例：无可变状态（reader 无状态），组合根/门面共用；隔离测试请自建实例。 */
const defaultVerifier = new AuditPackVerifier(new FilesystemArtifactReader());

/** 审计包复核静态门面（薄委托，无实现逻辑）。 */
export class AuditPacks {
  // 私有构造器：纯静态门面禁止实例化——没有任何实例构造路径，v8 函数计数恒为未执行。
  /* v8 ignore next */
  private constructor() {}

  /** 离线复核一个审计包（委托实例服务）。 */
  public static verify(
    pack: AuditPack,
    trustStore?: TrustStore,
    expected?: AuditPackExpectation | SignedReceiptSummary,
    anchorTrust?: Rfc3161TrustInput,
  ): AuditPackVerdict {
    return defaultVerifier.verify(pack, trustStore, expected, anchorTrust);
  }

  /** 流式复核回执存档文件（委托实例服务）。 */
  public static verifyFile(
    path: string,
    issuerId: string,
    trustStore?: TrustStore,
    expected?: AuditPackExpectation | SignedReceiptSummary,
    anchorTrust?: Rfc3161TrustInput,
  ): AuditArchiveVerdict {
    return defaultVerifier.verifyFile(path, issuerId, trustStore, expected, anchorTrust);
  }
}
