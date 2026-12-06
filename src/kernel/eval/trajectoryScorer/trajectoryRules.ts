import type { Trajectory } from "./trajectory.ts";
import type { TrajectoryFinding } from "./trajectoryFinding.ts";
import type { TrajectoryRulesOptions } from "./trajectoryRulesOptions.ts";
import type { TrajectoryVerdict } from "./trajectoryVerdict.ts";

/** 规则四件套评估器（纯静态）。 */
export class TrajectoryRules {
  // 纯静态工具类：私有构造器只为禁止实例化，任何运行路径都不会调用它。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 按规则四件套评一条轨迹（全部检查确定性、零模型调用）。
   * @param trajectory 轨迹投影（{@link TraceFold.fold} 产物）。
   * @param options 规则（未启用的项不出现在 findings）。
   * @returns 评测结论。
   */
  public static apply(
    trajectory: Trajectory,
    options: TrajectoryRulesOptions = {},
  ): TrajectoryVerdict {
    const findings: TrajectoryFinding[] = [];
    const total = trajectory.calls.length;
    if (options.maxSteps !== undefined) {
      const exceeded = total > options.maxSteps;
      findings.push({
        key: 'steps',
        score: exceeded ? 0 : 1,
        comment: exceeded
          ? `工具调用 ${String(total)} 次超过上界 ${String(options.maxSteps)}`
          : `工具调用 ${String(total)}/${String(options.maxSteps)} 次（上界内）`,
      });
    }
    if (options.toolWhitelist !== undefined) {
      const allowed = new Set(options.toolWhitelist);
      const violations = trajectory.calls.filter((call) => !allowed.has(call.name));
      findings.push({
        key: 'tool-whitelist',
        score: violations.length === 0 ? 1 : 0,
        comment:
          violations.length === 0
            ? `全部 ${String(total)} 次调用都在白名单内`
            : `白名单外调用：${[...new Set(violations.map((call) => call.name))].join(', ')}`,
      });
    }
    if (options.loopRepeatThreshold !== undefined) {
      const threshold = options.loopRepeatThreshold;
      const counts = new Map<string, number>();
      for (const call of trajectory.calls) {
        const fingerprint = `${call.name}#${call.argsDigest}`;
        counts.set(fingerprint, (counts.get(fingerprint) ?? 0) + 1);
      }
      const loops = [...counts.entries()].filter(([, count]) => count > threshold);
      findings.push({
        key: 'loop-fingerprint',
        score: loops.length === 0 ? 1 : 0,
        comment:
          loops.length === 0
            ? `无调用指纹重复超过 ${String(threshold)} 次`
            : `调用指纹重复超阈值：${loops
                  .map(([fingerprint, count]) => `${fingerprint.slice(0, 24)}…×${count}`)
                  .join(', ')}`,
      });
    }
    if (options.maxErrorRate !== undefined) {
      // 分母口径（review-r14 P3-9）：只数有配对结果的调用——流截断/取消时未配对调用
      // 不计入，分母缩小、单条失败即高错误率（偏保守方向，实测数字如实呈现于 comment）。
      const results = trajectory.calls.filter((call) => call.ok !== undefined);
      const failures = results.filter((call) => call.ok === false).length;
      const rate = results.length === 0 ? 0 : failures / results.length;
      const exceeded = rate > options.maxErrorRate;
      findings.push({
        key: 'error-rate',
        score: exceeded ? 0 : 1,
        comment: exceeded
          ? `错误率 ${rate.toFixed(2)}（${String(failures)}/${String(results.length)}）超过上界 ${String(options.maxErrorRate)}`
          : `错误率 ${rate.toFixed(2)}（${String(failures)}/${String(results.length)}，上界 ${String(options.maxErrorRate)} 内）`,
      });
    }
    return {
      findings,
      passed: findings.every((finding) => finding.score === 1),
      calls: total,
    };
  }
}
