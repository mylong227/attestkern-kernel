import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import type { SignedExecutionCertificate } from '../../contracts/ports/receipts/executionCertificate/signedExecutionCertificate.ts';
import type { SessionEvent } from '../../contracts/ports/runtime/event/sessionEvent.ts';
import type { AgentResult } from '../../contracts/ports/runtime/agent/agentResult.ts';
import { ExecutionCertificates } from '../receipts/executionCertificate/executionCertificates.ts';
import { EventMerkle } from '../receipts/eventMerkle.ts';
import { AsyncFileLock } from '../util/concurrency/asyncFileLock.ts';
import { atomicFileWriter } from '../util/concurrency/atomicFileWriter.ts';
import type { AttestKernelParts } from './attestKernelTypes/attestKernelParts.ts';
import { AttestKernelSupport } from './attestKernelSupport.ts';
import type { KernelShutdown } from './kernelShutdown.ts';

/** 同一内核的自动签证和显式导出使用同一份事件快照签发规则。 */
export class KernelCertificates {
  private issuingCertificates = 0;

  public constructor(
    private readonly parts: Pick<AttestKernelParts, 'storage' | 'certificatesDir' | 'certificateSigner' | 'receipts' | 'runtime'>,
    private readonly shutdown: Pick<KernelShutdown, 'noteCertificate'>,
  ) {}

  public get pending(): number {
    return this.issuingCertificates;
  }

  /**
   * 用**调用方已取得的事件快照**签发证书（不在内部重读事件流）。
   *
   * 导出路径必须复用同一次快照：先读 events 再调 `certificate(sessionId)` 会二次读取，
   * 在跑会话两次长度不同 ⇒ 包内事件与证书 eventCount/eventRoot 不匹配（自产包被自己判红）。
   * @param events 事件快照。
   * @param sessionId 会话 id。
   * @returns 已签名证书。
   */
  public async signCertificateOf(
    events: readonly SessionEvent[],
    sessionId: string,
    issuedAt?: string,
  ): Promise<SignedExecutionCertificate> {
    return await AttestKernelSupport.signCertificate(
      events,
      sessionId,
      this.parts.certificateSigner,
      this.parts.receipts,
      this.parts.runtime.tools.list(),
      issuedAt,
    );
  }

  /** 只签已提交的这轮历史，锁内读取附件外置后的实际版本。 */
  public async issueCertificate(result: AgentResult): Promise<AgentResult> {
    const dir = this.parts.certificatesDir;
    if (!dir) return result;
    if (result.persisted !== true) {
      this.shutdown.noteCertificate(false);
      return result;
    }
    const { sessionId, events } = result;
    const path = join(dir, AttestKernelSupport.certificateName(sessionId));
    let verified = false;
    const issue = async (): Promise<void> => {
      const expected = this.parts.storage.persistedView ? await this.parts.storage.persistedView(sessionId, events) : events;
      const committedRoot = EventMerkle.build(expected).root;
      const stored = await this.parts.storage.load(sessionId);
      if (!stored.length || stored.length !== events.length || EventMerkle.build(stored).root !== committedRoot) {
        throw new AttestError(ErrorCode.CONFLICT, '会话提交版本已变化，未签发证书');
      }
      await this.parts.receipts?.flush();
      const receipt = this.parts.receipts?.chain.summary();
      const signed = await this.signCertificateOf(stored, sessionId);
      const trustStore = this.parts.receipts?.trustStore();
      if (receipt && trustStore && Object.hasOwn(trustStore, signed.signature.kid)) {
        const verdict = ExecutionCertificates.verify(stored, signed, { trustStore, receipt });
        if (!verdict.ok || !verdict.signatureChecked) {
          throw new AttestError(ErrorCode.VERIFICATION_FAILED, '自动签证核验未通过');
        }
        verified = true;
      }
      const previous = await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
        return undefined;
      });
      if (previous !== undefined && JSON.parse(previous)?.certificate?.sessionId !== sessionId) {
        throw new AttestError(ErrorCode.CONFLICT, '旧证书属于其他会话，请先归档');
      }
      await atomicFileWriter.write(path, JSON.stringify(signed, null, 2) + '\n', { mode: 0o600, durable: true });
    };
    this.issuingCertificates++;
    try {
      if (this.parts.storage.withSessionLock) await this.parts.storage.withSessionLock(sessionId, issue);
      else await AsyncFileLock.run(path, issue);
      this.shutdown.noteCertificate(verified);
      return verified ? { ...result, certificateIssued: true } : result;
    } catch (error) {
      this.shutdown.noteCertificate(false);
      return { ...result, certificateError: AttestKernelSupport.messageOf(error) };
    } finally {
      this.issuingCertificates--;
    }
  }
}
