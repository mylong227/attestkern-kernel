import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { AttestKernelAuditBundle } from './attestKernelTypes/attestKernelAuditBundle.ts';
import type { AuditBundleExportOptions } from './attestKernelTypes/auditBundleExportOptions.ts';
import { AuditTimelineHtml } from '../receipts/auditTimelineHtml.ts';
import { AuditBundles } from '../receipts/auditBundle/auditBundles.ts';
import { AuditEvidenceComposer } from '../receipts/evidence/auditEvidenceComposer.ts';
import { EvidenceAnchoring } from '../receipts/evidence/evidenceAnchoring.ts';
import { EvidenceEnvelopeBuilder } from '../receipts/evidence/evidenceEnvelopeBuilder.ts';
import { InTotoStatements } from '../receipts/evidence/inTotoStatements.ts';
import type { EvidenceEnvelope } from '../../contracts/ports/receipts/evidenceEnvelope.ts';
import { AuditDeliveries } from '../receipts/auditDelivery/auditDeliveries.ts';
import type { AuditDeliveryOptions } from '../receipts/auditDelivery/auditDeliveryOptions.ts';
import type { ReliabilityReport } from '../eval/reliabilityReport.ts';
import { ReliabilityReports } from '../eval/reliabilityReport.ts';
import { AttestKernelSupport } from './attestKernelSupport.ts';
import type { SessionEvent } from '../../contracts/ports/runtime/event/sessionEvent.ts';
import type { ReceiptSigner } from '../receipts/receiptChain.ts';
import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import { log } from '../util/logger.ts';

/**
 * 单文件审计包导出的落账协作者（R1 上帝类收口）：
 * 组包 → 签名 → 落盘（裸 bundle / manifest+分片交付两形态，含 timeline.html）的
 * 确定性序列收进静态类；AttestKernel 只保留「取事件 / 校验入口 / 组 runs」的编排。
 */
export class AttestAuditBundleWriter {
  // 纯静态类：禁止实例化。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 构建并签名审计包，写入目标目录（裸 bundle.json 或 manifest+分片交付）。
   * @param input 包体输入（runs/receipts/可靠性摘要）+ 落盘上下文。
   * @returns 生成的文件路径 + 已签名包 + 摘要。
   * @throws AttestError 落盘失败（fail-closed，不交付半包）。
   */
  public static async write(input: {
    readonly exportedAt?: string | undefined;
    readonly runs: readonly { readonly events: readonly SessionEvent[]; readonly certificate: unknown }[];
    readonly receipts: readonly unknown[];
    readonly reliability: ReliabilityReport | undefined;
    readonly signer: ReceiptSigner;
    readonly workspaceRoot: string;
    readonly issuerId: string;
    readonly trustStore: () => unknown;
    readonly directory: string | undefined;
    readonly delivery: AuditDeliveryOptions | undefined;
    readonly options: AuditBundleExportOptions | undefined;
  }): Promise<AttestKernelAuditBundle> {
    const baseBundle = AuditBundles.build({
      runs: input.runs as never,
      receipts: input.receipts as never,
      exportedAt: input.exportedAt ?? (input.options?.evidence ? AuditEvidenceComposer.exportedAtOf(input.options.evidence) : new Date().toISOString()),
      ...(input.reliability !== undefined
        ? { reliability: ReliabilityReports.summaryForAat(input.reliability) }
        : {}),
    });
    const evidence = await AttestAuditBundleWriter.prepareEvidence(baseBundle, input.options);
    const bundle = evidence === undefined ? baseBundle : { ...baseBundle, evidence };
    const signed = await AuditBundles.sign(bundle, input.signer);
    const stamp = AttestKernelSupport.stamp();
    const target =
      input.directory === undefined
        ? join(
            input.workspaceRoot,
            '.attestkern',
            'audit-bundles',
            `${AttestKernelSupport.safeFilePart(input.issuerId)}-${stamp}.bundle`,
          )
        : resolve(input.directory);
    await mkdir(target, { recursive: true });
    const trustPath = join(target, 'trust.json');
    const digestPath = join(target, 'digest.txt');
    const digest = AuditBundles.digest(bundle);
    // M20：交付编码模式——提供 delivery 选项时写「manifest + 分片」（gzip/加密/分片），
    // 不再写裸 bundle.json；复核走同一条 CLI（verifyBundle.mjs 识别 manifest）。
    if (input.delivery !== undefined) {
      return AttestAuditBundleWriter.writeDelivered(target, signed, digest, trustPath, digestPath, {
        trustStore: input.trustStore,
        delivery: input.delivery,
        options: input.options,
      });
    }
    const bundlePath = join(target, 'bundle.json');
    await writeFile(bundlePath, `${JSON.stringify(signed, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    await writeFile(trustPath, `${JSON.stringify(input.trustStore(), null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    await writeFile(digestPath, `${digest}\n`, { encoding: 'utf8', mode: 0o600 });
    // M58 审计时间线：options.timeline 为 true 时产出自包含 HTML（零脚本、全转义），
    // 与机器 JSON 同源（同一 signed 包渲染——不复制事实，只改视图）。
    const timelineHtml = input.options?.timeline === true ? AuditTimelineHtml.generate(signed) : undefined;
    if (timelineHtml !== undefined) {
      const timelinePath = join(target, 'timeline.html');
      await writeFile(timelinePath, timelineHtml, { encoding: 'utf8', mode: 0o600 });
      return { directory: target, bundlePath, trustPath, digestPath, digest, signed, timelineHtml, timelinePath };
    }
    return { directory: target, bundlePath, trustPath, digestPath, digest, signed };
  }

  /** 证据装配：显式信封优先；配置边界外签名器时自动生成，随后尽力批量锚定。 */
  private static async prepareEvidence(
    bundle: Parameters<typeof AuditEvidenceComposer.compose>[0],
    options: AuditBundleExportOptions | undefined,
  ): Promise<EvidenceEnvelope | undefined> {
    let evidence = options?.evidence;
    if (evidence !== undefined && !AuditEvidenceComposer.matches(bundle, evidence)) {
      throw new AttestError(ErrorCode.VERIFICATION_FAILED, '预签证据与当前审计包不匹配，拒绝导出');
    }
    if (evidence === undefined && options?.evidenceSigner !== undefined) {
      evidence = await EvidenceEnvelopeBuilder.sealWithSigner({
        statement: AuditEvidenceComposer.compose(bundle),
        payloadType: InTotoStatements.PAYLOAD_TYPE,
      }, options.evidenceSigner) ?? undefined;
      if (evidence === undefined) {
        throw new AttestError(ErrorCode.VERIFICATION_FAILED, '审计包证据签名失败：拒绝导出无证据半成品');
      }
    }
    if (evidence === undefined || options?.transparencyAnchor === undefined) return evidence;
    const anchored = await EvidenceAnchoring.attach(options.transparencyAnchor, [evidence]);
    if (anchored.problems.length > 0 || anchored.unanchoredPayloadHashes.length > 0) {
      log.warn('audit.evidence.anchor_degraded', {
        problems: anchored.problems,
        unanchoredPayloadHashes: anchored.unanchoredPayloadHashes,
      });
    }
    return anchored.envelopes[0] ?? evidence;
  }

  /** 交付编码落盘（manifest + 分片 + 可选 timeline）；形态见 M20。 */
  private static async writeDelivered(
    target: string,
    signed: unknown,
    digest: string,
    trustPath: string,
    digestPath: string,
    input: {
      readonly trustStore: () => unknown;
      readonly delivery: AuditDeliveryOptions;
      readonly options: AuditBundleExportOptions | undefined;
    },
  ): Promise<AttestKernelAuditBundle> {
    const artifact = AuditDeliveries.encode(signed as Record<string, unknown>, input.delivery);
    const manifestPath = join(target, 'manifest.json');
    await writeFile(manifestPath, `${JSON.stringify(artifact.manifest, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    const partPaths: string[] = [];
    for (const part of artifact.parts) {
      const partPath = join(target, part.name);
      await writeFile(partPath, part.bytes, { mode: 0o600 });
      partPaths.push(partPath);
    }
    await writeFile(trustPath, `${JSON.stringify(input.trustStore(), null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    await writeFile(digestPath, `${digest}\n`, { encoding: 'utf8', mode: 0o600 });
    const timelineHtml = input.options?.timeline === true ? AuditTimelineHtml.generate(signed as never) : undefined;
    if (timelineHtml !== undefined) {
      const timelinePath = join(target, 'timeline.html');
      await writeFile(timelinePath, timelineHtml, { encoding: 'utf8', mode: 0o600 });
      return {
        directory: target,
        manifestPath,
        partPaths,
        delivery: {
          gzip: artifact.manifest.encoding.gzip,
          encrypted: artifact.manifest.encoding.encrypted,
          shards: artifact.manifest.parts.length,
        },
        trustPath,
        digestPath,
        digest,
        signed: signed as never,
        timelineHtml,
        timelinePath,
      };
    }
    return {
      directory: target,
      manifestPath,
      partPaths,
      delivery: {
        gzip: artifact.manifest.encoding.gzip,
        encrypted: artifact.manifest.encoding.encrypted,
        shards: artifact.manifest.parts.length,
      },
      trustPath,
      digestPath,
      digest,
      signed: signed as never,
    };
  }
}
