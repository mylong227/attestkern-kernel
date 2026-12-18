import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { MutationSite } from '../../../contracts/ports/eval/mutationSite.ts';
import type { MutationGateReport } from '../../../contracts/ports/eval/mutationGateReport.ts';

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
  /** 四个不变量的变异锚点表（数据 + 组合子，判定逻辑在 check 方法）。 */
  public static readonly SITES: readonly MutationSite[] = [
    {
      invariant: 'APPEND_ONLY',
      source: 'src/kernel/core/appendOnlyEventLog.ts',
      enforcementToken: 'Number.isInteger(size)',
      mutationTarget: 'if (!Number.isInteger(size) || size < 0 || size > this.events.length) {',
      mutationReplacement: 'if (!Number.isInteger(size) || size < 0 || size > this.events.length + 1) {',
      guardTest: 'tests/property/hashEventLog.property.test.ts',
      minCases: 4,
    },
    {
      invariant: 'APPEND_ONLY:truncate-window',
      source: 'src/kernel/core/appendOnlyEventLog.ts',
      enforcementToken: 'eventsFrom',
      mutationTarget: 'return size >= this.events.length ? [] : this.events.slice(Math.max(0, size));',
      mutationReplacement: 'return this.events.slice(Math.max(0, size + 1));',
      guardTest: 'tests/coverage/final2/core/coreSmall.coverage.test.ts',
      minCases: 8,
    },
    {
      invariant: 'APPEND_ONLY:rewind-off-by-one',
      source: 'src/kernel/core/appendOnlyEventLog.ts',
      enforcementToken: 'this.events.length = size;',
      mutationTarget: 'this.events.length = size;',
      mutationReplacement: 'this.events.length = Math.max(0, size - 1);',
      guardTest: 'tests/property/hashEventLog.property.test.ts',
      minCases: 4,
    },
    {
      invariant: 'TOOL_CALL_PAIR',
      source: 'src/kernel/core/loop/toolCallPairing.ts',
      enforcementToken: 'hasCall',
      mutationTarget: 'this.stageCall(call);\n    this.stageFailure(call, text, errorCode);',
      mutationReplacement: 'this.stageCall(call);',
      guardTest: 'tests/unit/metricsDenialFilter.test.ts',
      minCases: 1,
    },
    {
      invariant: 'TOOL_CALL_PAIR:reject-error-code-dropped',
      source: 'src/kernel/core/loop/toolCallPairing.ts',
      enforcementToken: 'hasCall',
      mutationTarget: 'this.stageCall(call);\n    this.stageFailure(call, text, errorCode);',
      mutationReplacement: 'this.stageCall(call);\n    this.stageFailure(call, text, undefined);',
      guardTest: 'tests/unit/metricsDenialFilter.test.ts',
      minCases: 5,
    },
    {
      invariant: 'TOOL_CALL_PAIR:reject-no-failure',
      source: 'src/kernel/core/loop/toolCallPairing.ts',
      enforcementToken: 'hasCall',
      mutationTarget: 'this.stageCall(call);\n    this.stageFailure(call, text, errorCode);',
      mutationReplacement: 'this.stageCall(call);',
      guardTest: 'tests/unit/metricsDenialFilter.test.ts',
      minCases: 5,
    },
    {
      invariant: 'COMPACTION_DETERMINISM',
      source: 'src/kernel/context/deterministicCompressor.ts',
      enforcementToken: 'DeterministicCompressor',
      mutationTarget: 'if (lines.length <= maxLines) {\n      return text;\n    }',
      mutationReplacement: "if (lines.length <= maxLines) {\n      return '';\n    }",
      guardTest: 'tests/coverage/core/deterministicCompressor.coverage.test.ts',
      minCases: 1,
    },
    {
      invariant: 'COMPACTION_DETERMINISM:budget',
      source: 'src/kernel/context/deterministicCompressor.ts',
      enforcementToken: 'DeterministicCompressor',
      mutationTarget: 'const budget = Math.max(0, maxLines - 1);',
      mutationReplacement: 'const budget = maxLines;',
      guardTest: 'tests/coverage/core/deterministicCompressor.coverage.test.ts',
      minCases: 1,
    },
    {
      invariant: 'COMPACTION_DETERMINISM:dedup',
      source: 'src/kernel/context/deterministicCompressor.ts',
      enforcementToken: 'DeterministicCompressor',
      mutationTarget: 'if (seen.has(fingerprint)) {',
      mutationReplacement: 'if (false) {',
      guardTest: 'tests/coverage/core/deterministicCompressor.coverage.test.ts',
      minCases: 1,
    },
    {
      invariant: 'RECEIPT_CHAIN_LINEAR',
      source: 'src/kernel/receipts/receiptChain.ts',
      enforcementToken: 'HashChain.equal(payload.previousReceiptHash, previousHash)',
      mutationTarget: 'if (!HashChain.equal(payload.previousReceiptHash, previousHash)) {',
      mutationReplacement: 'if (false) {',
      guardTest: 'tests/coverage/wave5/receipts-config/receiptChain.coverage.test.ts',
      minCases: 1,
    },
    {
      invariant: 'RECEIPT_CHAIN_LINEAR:seq',
      source: 'src/kernel/receipts/receiptChain.ts',
      enforcementToken: 'payload.seq !== expectedSeq',
      mutationTarget: 'if (payload.seq !== expectedSeq) {',
      mutationReplacement: 'if (false) {',
      guardTest: 'tests/coverage/wave5/receipts-config/receiptChain.coverage.test.ts',
      minCases: 1,
    },
    {
      invariant: 'RECEIPT_CHAIN_LINEAR:duplicate-id',
      source: 'src/kernel/receipts/receiptChain.ts',
      enforcementToken: 'seen.has(payload.receiptId)',
      mutationTarget: 'if (seen.has(payload.receiptId)) {',
      mutationReplacement: 'if (false) {',
      guardTest: 'tests/coverage/wave5/receipts-config/receiptChain.coverage.test.ts',
      minCases: 1,
    },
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
