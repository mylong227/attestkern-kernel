import { AatHashing } from "../../receipts/api/verification.ts";
import type { ExpectedTrajectory } from "./expectedTrajectory.ts";
import type { TraceMatchOptions } from "./traceMatchOptions.ts";
import type { Trajectory } from "./trajectory.ts";
import type { TrajectoryFinding } from "./trajectoryFinding.ts";

/**
 * 参考轨迹匹配评估器（M102）：判定「实际轨迹是否包含/等于参考轨迹的工具调用」。
 *
 * 四档语义（对齐 LangSmith trajectory-evals / agentevals）：
 *  - `strict`：实际调用序列与参考**同序同名**（argsMatch=exact 时参数也逐一相等）；
 *  - `unordered`：同集合乱序（多重集合相等）；
 *  - `subset`：实际不得多调（每个参考调用必须被覆盖，额外的实际调用记违规）；
 *  - `superset`：至少覆盖参考（实际可以多调）。
 * 参数比对：`exact` = 参数 JCS 摘要相等（与指纹同源，键序不敏感）；`ignore` = 只比
 * 工具名；按工具名 override（如只对 shell.run 要求参数精确）。
 */
export class TraceMatch {
  // 纯静态工具类：私有构造器只为禁止实例化，任何运行路径都不会调用它。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 评实际轨迹对参考轨迹的匹配度。
   *
   * 四档全部经**带键多重集合**（`name#argsDigest`，digest 仅 arg-sensitive 工具参与）
   * 比较——参数维度在 unordered/subset 档同样生效（review-r15 P1-2：与 agentevals
   * 对齐，exact 档不再被静默忽略）。
   * @param trajectory 实际轨迹（{@link TraceFold.fold} 产物）。
   * @param expected 参考轨迹。
   * @param options 档位（缺省 strict + ignore）。
   * @returns 单条结论（key: `trajectory-match`；comment 含差异明细）。
   */
  public static evaluate(
    trajectory: Trajectory,
    expected: ExpectedTrajectory,
    options: TraceMatchOptions = {},
  ): TrajectoryFinding {
    const mode = options.mode ?? 'strict';
    // 工具是否 arg-sensitive：exact 档（含按工具 override）才参与摘要比对。
    const wantsArgsOf = (name: string): boolean =>
      (options.argsMatchOverrides?.[name] ?? options.argsMatch ?? 'ignore') === 'exact';
    const keyOf = (name: string, args: unknown): string =>
      wantsArgsOf(name) ? `${name}#${AatHashing.sha256Jcs(args ?? null)}` : name;
    const expectedKeys = expected.calls.map((call) => keyOf(call.name, call.args));
    // digest 校正：arg-sensitive 工具的实际侧用该次调用自己的 argsDigest（fold 产物），
    // 参考侧用 expected.args。
    const actualKeys = trajectory.calls.map((call) =>
      wantsArgsOf(call.name) ? `${call.name}#${call.argsDigest}` : call.name,
    );
    const countOf = (keys: readonly string[]): Map<string, number> => {
      const counts = new Map<string, number>();
      for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);
      return counts;
    };
    let matched: boolean;
    let comment: string;
    if (mode === 'strict') {
      matched =
        actualKeys.length === expectedKeys.length &&
        actualKeys.every((key, index) => key === expectedKeys[index]);
      comment = matched
        ? `严格匹配通过：${String(actualKeys.length)} 次调用同序同名（参数档位由 --args-match 决定）`
        : `严格匹配失败：实际 ${actualKeys.map((key) => TraceMatch.nameOf(key)).join('→')} vs 参考 ${expectedKeys.map((key) => TraceMatch.nameOf(key)).join('→')}`;
    } else if (mode === 'unordered') {
      const actualCounts = countOf(actualKeys);
      const expectedCounts = countOf(expectedKeys);
      matched =
        actualCounts.size === expectedCounts.size &&
        [...expectedCounts.entries()].every(
          ([key, count]) => actualCounts.get(key) === count,
        );
      comment = matched
        ? `乱序匹配通过：${String(actualKeys.length)} 次调用同集合`
        : `集合匹配失败：实际 [${actualKeys.map((key) => TraceMatch.nameOf(key)).join(',')}] vs 参考 [${expectedKeys.map((key) => TraceMatch.nameOf(key)).join(',')}]`;
    } else if (mode === 'subset') {
      // actual ⊆ reference：每个实际调用必须被一个参考调用消耗（多重集合语义）。
      const expectedCounts = countOf(expectedKeys);
      const extra = actualKeys.filter((key) => {
        const remaining = expectedCounts.get(key) ?? 0;
        if (remaining <= 0) return true;
        expectedCounts.set(key, remaining - 1);
        return false;
      });
      matched = extra.length === 0;
      comment = matched
        ? `子集匹配通过：实际 ${String(actualKeys.length)} 次调用全部在参考内`
        : `子集匹配失败：实际多出调用 ${[...new Set(extra.map((key) => TraceMatch.nameOf(key)))].join(', ')}`;
    } else {
      // superset：reference ⊆ actual（每个参考调用必须被实际消耗）。
      const actualCounts = countOf(actualKeys);
      const missing = expectedKeys.filter((key) => {
        const remaining = actualCounts.get(key) ?? 0;
        if (remaining <= 0) return true;
        actualCounts.set(key, remaining - 1);
        return false;
      });
      matched = missing.length === 0;
      comment = matched
        ? `超集匹配通过：参考 ${String(expectedKeys.length)} 次调用全部被覆盖`
        : `超集匹配失败：参考缺失调用 ${[...new Set(missing.map((key) => TraceMatch.nameOf(key)))].join(', ')}`;
    }
    return {
      key: 'trajectory-match',
      score: matched ? 1 : 0,
      comment,
    };
  }

  /**
   * 取匹配键里的工具名（键形如 `name#digest`；无 digest 时就是工具名本身）。
   * @param key 匹配键。
   * @returns 工具名。
   */
  private static nameOf(key: string): string {
    const separator = key.indexOf('#');
    return separator < 0 ? key : key.slice(0, separator);
  }
}
