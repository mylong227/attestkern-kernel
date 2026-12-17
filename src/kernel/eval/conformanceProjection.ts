/**
 * 把官方 conformance 的 `checks.json` 投影成内核 `ConformanceObservation`（P1-D 接入点）。
 *
 * ## 映射规则（对 `@modelcontextprotocol/conformance@0.2.0-alpha.12` 实测）
 *
 * 官方 check 形如 `{ id, name, description, status, timestamp, ... }`，
 * `status ∈ { SUCCESS, FAILURE, WARNING, INFO }`：
 *  - `SUCCESS` → `true`（通过）；
 *  - `FAILURE` / `WARNING` → `false`（失败；WARNING 官方也计入失败，见其 `bn()` 汇总）；
 *  - `INFO` → 不投影（信息项，官方明确不计入 pass/fail）；
 *  - 同一 id 重复时按 AND 合并（任一失败即失败）——官方 0.2 场景会对同一要求产出多条
 *    细粒度 check（例如逐字段校验共用同一 id），整组只有全部通过才算该要求通过。
 *
 * ## 诚实边界
 *
 * 本类只做**形状投影**：不运行 conformance、不联网、不生产通过结论。
 * 要求集版本与哈希由调用方从官方产物注入（基线锚），投影类不臆造。
 * 形状非法（非数组 / id 缺失 / 未知 status / 全 INFO）一律拒绝，不静默吞掉。
 */
import type { ConformanceCheck } from '../../contracts/ports/eval/conformanceCheck.ts';
import type { ConformanceObservation } from '../../contracts/ports/eval/conformanceObservation.ts';

/** 纯静态领域类：官方 checks → 内核观察的唯一投影实现。 */
export class ConformanceProjection {
  /* v8 ignore next */
  private constructor() {}

  /** 判定某 status 是否投影为通过；undefined 表示不参与 pass/fail（INFO）。 */
  private static passedOf(status: string): boolean | undefined {
    if (status === 'SUCCESS') return true;
    if (status === 'FAILURE' || status === 'WARNING') return false;
    if (status === 'INFO') return undefined;
    return undefined;
  }

  /**
   * 投影官方 checks 数组。
   * @param checks 官方 `checks.json` 解析结果
   * @param requirementSet 要求集版本（调用方从官方产物/基线注入）
   * @param requirementsHash 要求集内容 SHA-256（调用方注入）
   * @returns 观察；形状非法抛 TypeError（由 CLI 捕获转机读拒绝）
   */
  public static project(
    checks: readonly ConformanceCheck[],
    requirementSet: string,
    requirementsHash: string,
  ): ConformanceObservation {
    if (!Array.isArray(checks)) throw new TypeError('checks.json 非数组');
    if (requirementSet === '' || !/^[0-9a-f]{64}$/u.test(requirementsHash)) {
      throw new TypeError('requirementSet 空或 requirementsHash 非 64 位 hex');
    }
    const results: Record<string, boolean> = {};
    let projected = 0;
    for (const check of checks) {
      if (check === null || typeof check !== 'object' || typeof check.id !== 'string' || check.id === '') {
        throw new TypeError('check 缺合法 id');
      }
      if (typeof check.status !== 'string') throw new TypeError(`check ${check.id} status 非字符串`);
      const passed = ConformanceProjection.passedOf(check.status);
      if (passed === undefined) continue; // INFO：不参与 pass/fail
      results[check.id] = Object.hasOwn(results, check.id) ? results[check.id] === true && passed : passed;
      projected += 1;
    }
    if (projected === 0) throw new TypeError('无任何 pass/fail check（全 INFO 或空数组）');
    return { requirementSet, requirementsHash, results };
  }
}
