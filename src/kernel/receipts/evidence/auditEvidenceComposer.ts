import { createHash } from 'node:crypto';
import type { AuditBundle } from '../../../contracts/ports/receipts/auditBundle.ts';
import type { EvidenceEnvelope } from '../../../contracts/ports/receipts/evidenceEnvelope.ts';
import type { InTotoStatement } from '../../../contracts/ports/receipts/inTotoStatement.ts';
import { Jcs } from '../../../foundation/jcs.ts';
import { InTotoStatements } from './inTotoStatements.ts';

/** 审计包 → in-toto Statement v1 的唯一绑定器；核心摘要排除 evidence 字段防自指循环。 */
export class AuditEvidenceComposer {
  /** 项目自定义审计包谓词类型。 */
  public static readonly PREDICATE_TYPE = 'https://attestkern.dev/evidence/audit-bundle/v1';

  private constructor() {}

  /** 构造绑定当前审计包核心内容的 Statement。 */
  public static compose(bundle: AuditBundle): InTotoStatement {
    const coreDigest = AuditEvidenceComposer.coreDigest(bundle);
    return {
      _type: 'https://in-toto.io/Statement/v1',
      subject: [{ name: 'audit-bundle', digest: { sha256: coreDigest } }],
      predicateType: AuditEvidenceComposer.PREDICATE_TYPE,
      predicate: {
        bundleVersion: bundle.version,
        exportedAt: bundle.exportedAt,
        sessionIds: bundle.sessions.map((session) => session.sessionId),
        receiptCount: bundle.receipts?.length ?? 0,
      },
    };
  }

  /** 计算审计包核心摘要（忽略可选 evidence 字段）。 */
  public static coreDigest(bundle: AuditBundle): string {
    const core: AuditBundle = {
      version: bundle.version,
      exportedAt: bundle.exportedAt,
      sessions: bundle.sessions,
      ...(bundle.graph !== undefined ? { graph: bundle.graph } : {}),
      ...(bundle.receipts !== undefined ? { receipts: bundle.receipts } : {}),
      ...(bundle.reliability !== undefined ? { reliability: bundle.reliability } : {}),
    };
    return createHash('sha256').update(Jcs.serialize(core), 'utf8').digest('hex');
  }

  /** 仅恢复预签包声明的导出时间。导出前仍需重算整个主体并核对。 */
  public static exportedAtOf(envelope: EvidenceEnvelope): string | undefined {
    try {
      const value: unknown = JSON.parse(envelope.payload);
      const time = InTotoStatements.isStatement(value) ? value.predicate['exportedAt'] : undefined;
      return typeof time === 'string' && Number.isFinite(Date.parse(time)) ? time : undefined;
    } catch {
      return undefined;
    }
  }

  /** 验证证据信封确实绑定当前审计包；换包/换主体/换谓词类型均拒绝。 */
  public static matches(bundle: AuditBundle, envelope: EvidenceEnvelope): boolean {
    try {
      const statement: unknown = JSON.parse(envelope.payload);
      if (!InTotoStatements.isStatement(statement)) return false;
      return Jcs.serialize(statement) === Jcs.serialize(AuditEvidenceComposer.compose(bundle));
    } catch {
      return false;
    }
  }
}
