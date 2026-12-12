import type { AatActionType } from '../../contracts/ports/receipts/aat/aatActionType.ts';
import type { AatOutcome } from '../../contracts/ports/receipts/aat/aatOutcome.ts';
import type { AatProblem } from '../../contracts/ports/receipts/aat/aatProblem.ts';
import type { AatRecord } from '../../contracts/ports/receipts/aat/aatRecord.ts';
import type { AatTrustLevel } from '../../contracts/ports/receipts/aat/aatTrustLevel.ts';
import type { AatVerdict } from '../../contracts/ports/receipts/aat/aatVerdict.ts';
import { AatHashing } from './aatHashing.ts';
import type { AatVerifyOptions } from "./aatVerifier/aatVerifyOptions.ts";
export type { AatVerifyOptions } from "./aatVerifier/aatVerifyOptions.ts";

/**
 * AAT 离线复核（从 `AatExporter` 抽出，控制类行数预算）。
 *
 * 与 `conformalAatVerifier` 的分工不变：本类只校验**结构面**（字段 / 枚举 / 链 / 时序 /
 * 授权绑定）；共形语义由 `ConformalAatVerifier` 负责。`AatExporter.verify` 保持原签名，
 * 一步委派到这里，调用方零改动。
 */
export class AatVerifier {
  private static readonly ACTION_TYPES: ReadonlySet<string> = new Set<AatActionType>([
    'tool_call',
    'tool_response',
    'decision',
    'delegation',
    'escalation',
    'error',
    'lifecycle',
  ]);

  private static readonly OUTCOMES: ReadonlySet<string> = new Set<AatOutcome>([
    'success',
    'failure',
    'timeout',
    'denied',
    'escalated',
  ]);

  private static readonly TRUST_LEVELS: ReadonlySet<string> = new Set<AatTrustLevel>([
    'L0',
    'L1',
    'L2',
    'L3',
    'L4',
  ]);

  /** 纯静态类：禁止实例化。 */
  // 私有构造器：纯静态类禁止实例化——没有任何实例构造路径，v8 函数计数恒为未执行。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 离线复核 AAT 记录。
   * @param records 记录数组。
   * @param options `requirePrincipal` 为 true 时缺 principal 报问题（AAT -07 起为必填）。
   * @returns 结论（含全部问题码）。
   */
  public static verify(
    records: readonly AatRecord[],
    options: AatVerifyOptions = {},
  ): AatVerdict {
    const problems: AatProblem[] = [];
    const seen = new Set<string>();
    const decisionIds = new Set<string>();
    const authorizationIds = new Set<string>();
    let priorTimestamp = Number.NEGATIVE_INFINITY;
    for (let index = 0; index < records.length; index += 1) {
      const record = records[index];
      if (record === undefined || record === null) {
        problems.push({ code: 'MISSING_FIELD', detail: `record at index ${String(index)} is missing` });
        continue;
      }
      const where = record.recordId;
      AatVerifier.requireString(record.recordId, 'recordId', where, problems);
      AatVerifier.requireString(record.timestamp, 'timestamp', where, problems);
      AatVerifier.requireString(record.agentId, 'agentId', where, problems);
      AatVerifier.requireString(record.agentVersion, 'agentVersion', where, problems);
      AatVerifier.requireString(record.sessionId, 'sessionId', where, problems);
      if (!AatVerifier.ACTION_TYPES.has(record.actionType)) {
        problems.push({
          code: 'UNKNOWN_ACTION_TYPE',
          recordId: where,
          detail: `unknown actionType: ${String(record.actionType)}`,
        });
      }
      if (!AatVerifier.OUTCOMES.has(record.outcome)) {
        problems.push({
          code: 'UNKNOWN_ACTION_TYPE',
          recordId: where,
          detail: `unknown outcome: ${String(record.outcome)}`,
        });
      }
      if (!AatVerifier.TRUST_LEVELS.has(record.trustLevel)) {
        problems.push({
          code: 'MISSING_FIELD',
          recordId: where,
          detail: `unknown trustLevel: ${String(record.trustLevel)}`,
        });
      }
      if (seen.has(record.recordId)) {
        problems.push({
          code: 'DUPLICATE_RECORD_ID',
          recordId: where,
          detail: 'recordId repeated',
        });
      }
      seen.add(record.recordId);
      if (record.sessionId !== records[0]?.sessionId) {
        problems.push({
          code: 'SESSION_MISMATCH',
          recordId: where,
          detail: `sessionId ${record.sessionId} != ${String(records[0]?.sessionId)}`,
        });
      }
      AatVerifier.verifyChain(record, index, records, problems);
      const parsed = Date.parse(record.timestamp);
      if (Number.isFinite(parsed)) {
        if (parsed < priorTimestamp) {
          problems.push({
            code: 'TIMESTAMP_REGRESSION',
            recordId: where,
            detail: 'timestamp regressed',
          });
        }
        priorTimestamp = parsed;
      }
      if (record.sequenceNumber !== undefined) {
        if (record.sequenceNumber !== index) {
          problems.push({
            code: 'SEQUENCE_GAP',
            recordId: where,
            detail: `sequenceNumber expected ${String(index)}, got ${String(record.sequenceNumber)}`,
          });
        }
      }
      if (
        record.actionType === 'decision' &&
        (record.outcome === 'denied' || record.outcome === 'escalated') &&
        record.recordPhase !== 'pre_execution'
      ) {
        problems.push({
          code: 'PRE_EXECUTION_REQUIRED',
          recordId: where,
          detail: 'denied/escalated decision must be pre_execution',
        });
      }
      if (record.actionType === 'delegation' && record.outcome === 'denied' && record.recordPhase !== 'pre_execution') {
        problems.push({
          code: 'PRE_EXECUTION_REQUIRED',
          recordId: where,
          detail: 'denied delegation must be pre_execution',
        });
      }
      if (record.actionType === 'decision') decisionIds.add(record.recordId);
      if (record.actionType === 'decision') {
        const reused = AatVerifier.authorizationReuse(record, authorizationIds);
        if (reused !== undefined) problems.push(reused);
      }
      if (record.authorizationRecordId !== undefined && !decisionIds.has(record.authorizationRecordId)) {
        problems.push({
          code: 'CHAIN_BROKEN',
          recordId: where,
          detail: `authorizationRecordId ${record.authorizationRecordId} does not resolve to an earlier decision`,
        });
      }
      if (options.requirePrincipal === true && record.principal === undefined) {
        problems.push({
          code: 'PRINCIPAL_MISSING',
          recordId: where,
          detail: 'principal is required',
        });
      }
    }
    // 2026-12-12 CR2 M5：`session_hash` 是**记录自述**，必须与「链尾之前的记录」重算值比对；
    // 旧实现直接回吐自述值——改写 `session_end` 一行即可伪造结论（链尾之后无记录覆盖它）。
    const last = records.at(-1);
    const lastDetail = AatVerifier.recordOf(last?.actionDetail);
    const detail = lastDetail['session_hash'];
    if (last !== undefined && last !== null && lastDetail['event'] === 'session_end') {
      // `record_count` 是最后一条记录的自述字段，链上没有任何后继记录覆盖它——
      // 不核对就能改大/改小而不破坏 session_hash（自述审计计数可伪造）。
      const declaredCount = lastDetail['record_count'];
      // `record_count` 不是历史 AAT 的必填字段：只有自述了才核对（缺失不判红，保持兼容）。
      // 自述值必须与实际条数一致——非数字同样按「不符」处理（不可伪造的审计计数）。
      if (declaredCount !== undefined && declaredCount !== records.length - 1) {
        problems.push({
          code: 'SESSION_HASH_MISMATCH',
          recordId: last.recordId,
          detail: `session_end.record_count=${String(declaredCount)} 与实际记录数 ${String(records.length - 1)} 不符`,
        });
      }
    }
    if (typeof detail === 'string') {
      const expected = AatHashing.hashOfRecords(records.slice(0, -1));
      if (detail !== expected) {
        problems.push({
          code: 'SESSION_HASH_MISMATCH',
          recordId: last?.recordId,
          detail: `session_hash ${detail.slice(0, 12)}… 与按记录重算的 ${expected.slice(0, 12)}… 不符`,
        });
      }
      return { ok: problems.length === 0, problems, sessionHash: expected };
    }
    return { ok: problems.length === 0, problems, sessionHash: AatHashing.hashOfRecords(records) };
  }

  /**
   * 校验单条记录的链字段（prevHash / parentRecordId）。
   * @param record 当前记录。
   * @param index 当前下标。
   * @param records 全量记录。
   * @param problems 问题收集器。
   * @returns 无返回值。
   */
  private static verifyChain(
    record: AatRecord,
    index: number,
    records: readonly AatRecord[],
    problems: AatProblem[],
  ): void {
    const prior = index > 0 ? records[index - 1] : undefined;
    if (index === 0) {
      if (record.prevHash !== null) {
        problems.push({
          code: 'CHAIN_BROKEN',
          recordId: record.recordId,
          detail: 'genesis prevHash must be null',
        });
      }
      if (record.parentRecordId !== null) {
        problems.push({
          code: 'CHAIN_BROKEN',
          recordId: record.recordId,
          detail: 'genesis parentRecordId must be null',
        });
      }
      return;
    }
    if (prior === undefined) return;
    const expected = AatHashing.hashOf(prior);
    if (record.prevHash !== expected) {
      problems.push({
        code: 'CHAIN_BROKEN',
        recordId: record.recordId,
        detail: `prevHash expected ${expected}`,
      });
    }
    if (record.parentRecordId !== prior.recordId) {
      problems.push({
        code: 'CHAIN_BROKEN',
        recordId: record.recordId,
        detail: `parentRecordId expected ${prior.recordId}`,
      });
    }
  }

  /**
   * 单次授权复用检查（AAT §6.4）。
   * @param record 当前决策记录。
   * @param seen 已出现过的 authorizationId。
   * @returns 复用问题；首次出现返回 undefined。
   */
  private static authorizationReuse(
    record: AatRecord,
    seen: Set<string>,
  ): AatProblem | undefined {
    const authorizationId = AatVerifier.recordOf(record.actionDetail)['authorization_id'];
    if (typeof authorizationId !== 'string' || authorizationId === '') return undefined;
    if (seen.has(authorizationId)) {
      return {
        code: 'AUTHORIZATION_REUSED',
        recordId: record.recordId,
        detail: `authorization ${authorizationId} reused`,
      };
    }
    seen.add(authorizationId);
    return undefined;
  }

  /**
   * 把外部 JSON 的 actionDetail 收敛为对象（缺字段/非对象返回空对象）。
   *
   * 复核器直接吃不可信输入：旧实现对 `actionDetail['…']` 裸解引用，畸形 AAT
   * 会抛 TypeError 而不是给出机读问题码。
   * @param value 原始 actionDetail。
   * @returns 记录对象。
   */
  private static recordOf(value: unknown): Readonly<Record<string, unknown>> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  }

  /**
   * 必填字符串字段校验。
   * @param value 字段值。
   * @param field 字段名。
   * @param recordId 记录定位。
   * @param problems 问题收集器。
   * @returns 无返回值。
   */
  private static requireString(
    value: unknown,
    field: string,
    recordId: string,
    problems: AatProblem[],
  ): void {
    if (typeof value !== 'string' || value.length === 0) {
      problems.push({
        code: 'MISSING_FIELD',
        recordId,
        detail: `${field} is required`,
      });
    }
  }
}
