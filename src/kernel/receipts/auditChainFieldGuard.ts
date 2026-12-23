import { Shape } from '../../foundation/shape/shape.ts';
import type { AuditChainFieldProblem } from "./auditChainFieldGuard/auditChainFieldProblem.ts";
import type { AuditChainFieldVerdict } from "./auditChainFieldGuard/auditChainFieldVerdict.ts";
import type { ChainFields } from "../../contracts/ports/runtime/runtimeTelemetry/chainFields.ts";
export type { AuditChainFieldProblem } from "./auditChainFieldGuard/auditChainFieldProblem.ts";
export type { AuditChainFieldProblemCode } from "./auditChainFieldGuard/auditChainFieldProblemCode.ts";
export type { AuditChainFieldVerdict } from "./auditChainFieldGuard/auditChainFieldVerdict.ts";
export type { ChainFields } from "../../contracts/ports/runtime/runtimeTelemetry/chainFields.ts";

/**
 * 链字段读取守卫（R4/p01-4）：**有内容必须带链字段**。
 *
 * ## 为什么需要（fail-closed）
 * `RuntimeObservation` 与 `AuditEvent` 的 `seq`/`prev`/`hash` 都是可选的（兼容旧写入器）。
 * 类型层因此允许「解析成功但没有链字段的记录」，而 `payload`/`detail` 又是 `unknown`：
 * 任何新增读取器都会默认拿到 `undefined` 而不是类型错误——「抹掉链字段」于是从「篡改」
 * 降级为「不可校验」，哨兵读成健康（R4/p01-3 同源风险的记录级版本）。
 *
 * 本守卫把「整表一律无链字段」与「部分记录缺链字段」分开，两者都不算健康：
 *  - `legacy`：全部记录都不带任何链字段（旧格式，或拥有写权限者整体剥除——文件格式不可自证）；
 *  - `missing`：至少一条缺字段（部分剥除/损坏，机读码 `CHAIN_FIELDS_MISSING`）。
 *
 * 读取方必须按 verdict 决定是否继续：`legacy` ⇒ 标「不可验证」并在健康面板降级；
 * `missing` ⇒ 直接拒绝（`CHAIN_FIELDS_MISSING`）。**不得**把两者读成 ok。
 */
export class AuditChainFieldGuard {
  /** 纯静态类：禁止实例化。 */
  private constructor() {}

  /** 完整链字段形态（`seq` 从 1 递增，`prev`/`hash` 为哈希串）。 */
  private static readonly FULL_SHAPE = Shape.objectOf({
    seq: Shape.isNonNegativeInt,
    prev: Shape.isString,
    hash: Shape.isString,
  });

  /**
   * 检查一组记录的链字段完整性。
   * @param entries 已解析的记录（`RuntimeObservation` / `AuditEvent` 等带 seq/prev/hash 的值）。
   * @returns 完整性结论 + 通过时的有序链字段（与 `entries` 一一对应）。
   */
  public static inspect(entries: readonly unknown[]): {
    readonly verdict: AuditChainFieldVerdict;
    readonly chains: readonly ChainFields[];
  } {
    const problems: AuditChainFieldProblem[] = [];
    const chains: ChainFields[] = [];
    let withAnyField = 0;
    for (const [index, entry] of entries.entries()) {
      const position = index + 1;
      if (AuditChainFieldGuard.FULL_SHAPE(entry)) {
        withAnyField += 1;
        chains.push({ seq: entry.seq, prev: entry.prev, hash: entry.hash });
        continue;
      }
      const hasAny = AuditChainFieldGuard.hasAnyField(entry);
      if (hasAny) withAnyField += 1;
      problems.push({
        code: hasAny ? 'CHAIN_FIELDS_MISSING' : 'CHAIN_FIELDS_ABSENT',
        position,
        detail: `第 ${String(position)} 条记录${hasAny ? '链字段不全（seq/prev/hash 缺项）' : '没有任何链字段'}：有内容却不可校验`,
      });
    }
    const legacy = entries.length > 0 && problems.length === entries.length && withAnyField === 0;
    return {
      verdict: {
        complete: problems.length === 0,
        legacy,
        missing: problems.length > 0 && !legacy,
        problems,
      },
      chains: problems.length === 0 ? chains : [],
    };
  }

  /**
   * 记录是否带了任一链字段（用于区分「旧格式整体缺失」与「部分剥除」）。
   * @param entry 待判定记录。
   * @returns 三个链字段里至少一个存在时为 true。
   */
  private static hasAnyField(entry: unknown): boolean {
    if (!Shape.isObject(entry)) return false;
    return entry['seq'] !== undefined || entry['prev'] !== undefined || entry['hash'] !== undefined;
  }
}
