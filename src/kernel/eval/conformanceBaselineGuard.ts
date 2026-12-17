import type { ConformanceBaseline } from '../../contracts/ports/eval/conformanceBaseline.ts';
import type { ConformanceObservation } from '../../contracts/ports/eval/conformanceObservation.ts';
import type { ConformanceProblemCode } from '../../contracts/ports/eval/conformanceProblemCode.ts';
import type { ConformanceReport } from '../../contracts/ports/eval/conformanceReport.ts';

/**
 * conformance 基线守卫（P1-D 内核侧可落地部分，借用 MCP expected-failures 范式）。
 *
 * 与「预期成功」的普通测试相反，本守卫把**预期失败项**也纳入判据：
 *  - 预期失败的检查若**通过** → `expected-failure-passed`：协议/工具行为变了，必须显式更新基线；
 *  - 基线外的检查若**失败** → `unexpected-failure`：新回归；
 *  - 要求集版本或哈希不符 → 基线针对的协议定义变了，不可沿用；
 *  - 基线里声明的项在观察中缺失 → `missing-check`（fail-closed，不假设其失败或成功）。
 *
 * 这是可证伪门禁原语：不联网、不绑具体协议，宿主把官方 TCK / conformance 的 JSON 结果
 * 投影成 `ConformanceObservation` 即可。本类不伪造 conformance 结论——未接官方结果时无观察输入。
 */
export class ConformanceBaselineGuard {
  /** 比对基线与观察；任何问题码出现即 ok=false。 */
  public static compare(
    baseline: ConformanceBaseline,
    observation: ConformanceObservation,
  ): ConformanceReport {
    const problems: { code: ConformanceProblemCode; check: string; detail: string }[] = [];
    const expected = new Set(baseline.expectedFailures);
    if (expected.size !== baseline.expectedFailures.length) {
      problems.push({ code: 'invalid-input', check: '*', detail: '基线 expectedFailures 含重复 id' });
    }
    if (baseline.requirementSet !== observation.requirementSet) {
      problems.push({
        code: 'requirement-set-mismatch',
        check: '*',
        detail: `要求集版本不符：基线 ${String(baseline.requirementSet)} / 观察 ${String(observation.requirementSet)}`,
      });
    }
    if (baseline.requirementsHash !== observation.requirementsHash) {
      problems.push({
        code: 'requirements-hash-mismatch',
        check: '*',
        detail: `要求集哈希不符：基线 ${String(baseline.requirementsHash)} / 观察 ${String(observation.requirementsHash)}`,
      });
    }
    const required = new Set(Object.values(baseline.requiredChecks ?? {}).flat());
    for (const id of required) {
      if (!expected.has(id) && !Object.hasOwn(observation.results, id)) {
        problems.push({ code: 'missing-check', check: id, detail: '缺少必需计分项' });
      }
    }
    let confirmed = 0;
    for (const id of baseline.expectedFailures) {
      const passed = observation.results[id];
      if (passed === undefined) {
        problems.push({ code: 'missing-check', check: id, detail: '基线声明的检查项在观察中缺失' });
      } else if (passed) {
        problems.push({
          code: 'expected-failure-passed',
          check: id,
          detail: '预期失败的检查项已通过：协议行为或工具版本变化，必须显式更新基线',
        });
      } else {
        confirmed += 1;
      }
    }
    for (const [id, passed] of Object.entries(observation.results)) {
      if (!passed && !expected.has(id)) {
        problems.push({ code: 'unexpected-failure', check: id, detail: '基线外的检查项失败（新回归）' });
      }
    }
    return {
      ok: problems.length === 0,
      problems,
      checks: Object.keys(observation.results).length,
      expectedFailuresConfirmed: confirmed,
    };
  }
}
