import type { CriterionResult } from "./selfChecklist/criterionResult.ts";
export type { ChecklistVerdict } from "./selfChecklist/checklistVerdict.ts";
export type { Criterion } from "./selfChecklist/criterion.ts";
export type { CriterionResult } from "./selfChecklist/criterionResult.ts";

import type { ChecklistVerdict } from "./selfChecklist/checklistVerdict.ts";
import type { Criterion } from "./selfChecklist/criterion.ts";
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';

/** 「假完成」文本标记：产物中出现即与完成声明矛盾。 */
const PLACEHOLDER_MARKS: readonly RegExp[] = [
  /\bTODO\b/,
  /\bTBD\b/,
  /\bFIXME\b/,
  /占位/,
  /后续补/,
  /待实现/,
  /以后再/,
];

/**
 * 自验证清单：显式判据集 + 机械验证 + fail-closed 判定。
 */
export class SelfChecklist {
  /** 判据注册表（id → 判据；重复 id 以最后登记为准）。 */
  private readonly criteria = new Map<string, Criterion>();

  /**
   * 登记一条完成判据（重复 id 覆盖——以最后一次登记为准）。
   * @param id 判据 id（稳定）
   * @param desc 判据描述
   * @param verify 验证函数（false/抛错 = 不过）
   * @returns this（链式登记）
   */
  public criterion(id: string, desc: string, verify: () => boolean | Promise<boolean>): this {
    this.criteria.set(id, { id, desc, verify });
    return this;
  }

  /**
   * 批量登记「产物文本无占位符」判据：claims 中任一文本含 TODO/TBD/占位/待实现 等标记即判负。
   * @param claims 产物文本（如提交说明、总结报告、代码片段）
   * @returns this（链式登记）
   */
  public noPlaceholders(...claims: readonly string[]): this {
    return this.criterion(
      'no-placeholders',
      `产物文本不得含未完成标记（TODO/TBD/FIXME/占位/后续补/待实现/以后再）`,
      () => claims.every((c) => !PLACEHOLDER_MARKS.some((re) => re.test(c))),
    );
  }

  /**
   * 评估全部判据（fail-closed：验证函数抛错 = 不过）。
   * @returns 整体判定与逐条明细
   */
  public async evaluate(): Promise<ChecklistVerdict> {
    const results: CriterionResult[] = [];
    for (const c of this.criteria.values()) {
      try {
        const ok = await c.verify();
        results.push(
          ok
            ? { id: c.id, desc: c.desc, passed: true }
            : { id: c.id, desc: c.desc, passed: false, reason: `验证返回 false` },
        );
      } catch (err) {
        results.push({ id: c.id, desc: c.desc, passed: false, reason: String(err) });
      }
    }
    const failures = results.filter((r) => !r.passed).map((r) => r.id);
    return { passed: failures.length === 0, results, failures };
  }

  /**
   * 断言完成（fail-closed）：任一判据不过即抛错，把「假完成」挡在声明之前。
   * @returns 无返回值（通过即正常返回）；任一判据未通过时抛错（错误信息含全部失败判据 id）
   * @throws 任一判据未通过时抛错
   */
  public async assertDone(): Promise<void> {
    const verdict = await this.evaluate();
    if (!verdict.passed) {
      const detail = verdict.results
        .filter((r) => !r.passed)
        // 不过的判据在 evaluate 里必带 reason（false 与抛错两条路径都会写），兜底不可达。
        .map((r) => `${r.id}(${r.reason as string})`)
        .join('; ');
      throw new AttestError(ErrorCode.INTERNAL_ERROR, `自验证清单未通过（假完成拦截）：${String(detail)}`);
    }
  }
}
