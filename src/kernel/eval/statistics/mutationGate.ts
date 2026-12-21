import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { MutationSite } from '../../../contracts/ports/eval/mutationSite.ts';
import type { MutationGateReport } from '../../../contracts/ports/eval/mutationGateReport.ts';

/** 同一守卫的所有变异共用源码位置与最低用例数，避免漏改某个变异。 */
const guardedBy = (source: string, guardTest: string, minCases: number) => (
  invariant: string, enforcementToken: string, [mutationTarget, mutationReplacement]: readonly [string, string],
): MutationSite => ({ source, guardTest, minCases, invariant, enforcementToken, mutationTarget, mutationReplacement });

const append = guardedBy('src/kernel/core/appendOnlyEventLog.ts',
  'tests/property/hashEventLog.property.test.ts', 4);
const truncateWindow = guardedBy('src/kernel/core/appendOnlyEventLog.ts',
  'tests/coverage/final2/core/coreSmall.coverage.test.ts', 8);
const pairing = guardedBy('src/kernel/core/loop/toolCallPairing.ts',
  'tests/unit/metricsDenialFilter.test.ts', 5);
const compaction = guardedBy('src/kernel/util/deterministicCompressor.ts',
  'tests/coverage/core/deterministicCompressor.coverage.test.ts', 1);
const receipt = guardedBy('src/kernel/receipts/receiptChain.ts',
  'tests/coverage/wave5/receipts-config/receiptChain.coverage.test.ts', 1);
const approval = guardedBy('src/kernel/adapters/approval/ruleApproval.ts',
  'tests/property/approvalPriority.property.test.ts', 2);
const storage = guardedBy('src/kernel/adapters/storage/memoryStorage.ts',
  'tests/property/storageAppend.property.test.ts', 2);

/**
 * 变异锚点门禁（2026-12 P0-C）。
 *
 * `MutationGate` 本身做确定性静态锚点复核；`scripts/mutationGate.ts` 在隔离副本应用变异并
 * spawn 定向守卫测试，证明「测试绿」确实能发现核心不变量破坏：
 * 1. 每个不变量的 fail-closed 判定标记仍在源文件中（标记被删/改名 → 变异锚点失效，红）；
 * 2. 每个守卫测试文件仍存在且有足够用例数（守卫被删/掏空 → 红）；
 * 3. 每个变异目标恰好命中一次，未杀死的变异即整门禁失败。
 */
export class MutationGate {
  /** 关键域变异锚点。每条变异独立运行对应的行为测试。 */
  public static readonly SITES: readonly MutationSite[] = [
    append('APPEND_ONLY', 'Number.isInteger(size)', [
      'if (!Number.isInteger(size) || size < 0 || size > this.events.length) {',
      'if (!Number.isInteger(size) || size < 0 || size > this.events.length + 1) {',
    ]),
    truncateWindow('APPEND_ONLY:truncate-window', 'eventsFrom', [
      'return size >= this.events.length ? [] : this.events.slice(Math.max(0, size));',
      'return this.events.slice(Math.max(0, size + 1));',
    ]),
    append('APPEND_ONLY:rewind-off-by-one', 'this.events.length = size;', [
      'this.events.length = size;',
      'this.events.length = Math.max(0, size - 1);',
    ]),
    pairing('TOOL_CALL_PAIR', 'hasCall', [
      'this.stageCall(call);\n    this.stageFailure(call, text, errorCode);',
      'this.stageFailure(call, text, errorCode);',
    ]),
    pairing('TOOL_CALL_PAIR:reject-error-code-dropped', 'hasCall', [
      'this.stageCall(call);\n    this.stageFailure(call, text, errorCode);',
      'this.stageCall(call);\n    this.stageFailure(call, text, undefined);',
    ]),
    pairing('TOOL_CALL_PAIR:reject-no-failure', 'hasCall', [
      'this.stageCall(call);\n    this.stageFailure(call, text, errorCode);',
      'this.stageCall(call);',
    ]),
    compaction('COMPACTION_DETERMINISM', 'DeterministicCompressor', [
      'if (lines.length <= maxLines) {\n      return text;\n    }',
      "if (lines.length <= maxLines) {\n      return '';\n    }",
    ]),
    compaction('COMPACTION_DETERMINISM:budget', 'DeterministicCompressor', [
      'const budget = Math.max(0, maxLines - 1);',
      'const budget = maxLines;',
    ]),
    compaction('COMPACTION_DETERMINISM:dedup', 'DeterministicCompressor', [
      'if (seen.has(fingerprint)) {',
      'if (false) {',
    ]),
    receipt('RECEIPT_CHAIN_LINEAR', 'HashChain.equal(payload.previousReceiptHash, previousHash)', [
      'if (!HashChain.equal(payload.previousReceiptHash, previousHash)) {',
      'if (false) {',
    ]),
    receipt('RECEIPT_CHAIN_LINEAR:seq', 'payload.seq !== expectedSeq', [
      'if (payload.seq !== expectedSeq) {',
      'if (false) {',
    ]),
    receipt('RECEIPT_CHAIN_LINEAR:duplicate-id', 'seen.has(payload.receiptId)', [
      'if (seen.has(payload.receiptId)) {',
      'if (false) {',
    ]),
    approval('APPROVAL:deny-priority', "decisions.includes('deny')", [
      "if (decisions.includes('deny')) {",
      "if (decisions[0] === 'deny') {",
    ]),
    approval('APPROVAL:command-boundary', 'target !== prefix', [
      'target.startsWith(`${prefix} `)',
      'target.startsWith(prefix)',
    ]),
    storage('STORAGE_APPEND:prefix-content', 'isDeepStrictEqual(bucket, events.slice(0, fromCount))', [
      '!isDeepStrictEqual(bucket, events.slice(0, fromCount))',
      'false',
    ]),
    storage('STORAGE_APPEND:stale-writer', 'bucket.length !== fromCount', [
      'const bucket = this.buckets.get(sessionId) ?? [];',
      'const bucket = (this.buckets.get(sessionId) ?? []).slice(0, fromCount);',
    ]),
  ];

  /**
   * 检查全部锚点。
   * @param root 仓库根目录。
   * @returns 门禁报告。
   */
  public static check(root: string): MutationGateReport {
    const sites = MutationGate.SITES.map((site) => MutationGate.checkSite(root, site));
    return { ok: sites.every((site) => site.ok), sites };
  }

  /**
   * 应用单个源码变异；目标不是恰好命中一次时 fail-closed 返回 undefined。
   * @param sourceText 原始源码。
   * @param site 变异站点。
   * @returns 变异后的源码；不可安全应用时为 undefined。
   */
  public static apply(sourceText: string, site: MutationSite): string | undefined {
    const count = sourceText.split(site.mutationTarget).length - 1;
    if (site.mutationTarget === '' || count !== 1 || site.mutationReplacement === site.mutationTarget) return undefined;
    return sourceText.replace(site.mutationTarget, () => site.mutationReplacement);
  }

  /** 单锚点检查：判定标记存在 + 守卫测试用例数达标。 */
  private static checkSite(
    root: string,
    site: MutationSite,
  ): MutationGateReport['sites'][number] {
    const sourcePath = join(root, site.source);
    const testPath = join(root, site.guardTest);
    const sourceText = existsSync(sourcePath) ? readFileSync(sourcePath, 'utf8') : '';
    const tokenFound = sourceText.includes(site.enforcementToken);
    const mutationReady = MutationGate.apply(sourceText, site) !== undefined;
    const testExists = existsSync(testPath);
    const caseCount = testExists
      ? (readFileSync(testPath, 'utf8').match(/\b(?:test|it)\s*\(/gu) ?? []).length
      : 0;
    return {
      invariant: site.invariant,
      tokenFound,
      mutationReady,
      testExists,
      caseCount,
      ok: tokenFound && mutationReady && testExists && caseCount >= site.minCases,
    };
  }
}
