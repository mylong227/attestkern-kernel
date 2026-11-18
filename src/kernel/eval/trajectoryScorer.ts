import type { SessionEvent } from '../../contracts/ports/runtime/event.ts';
import { AatHashing } from '../receipts/aatHashing.ts';
import { KernelTexts } from '../util/kernelTexts.ts';

/** 轨迹中的单次工具调用投影（确定性摘要：同 name + 同参数 = 同指纹）。 */
export interface TrajectoryCall {
  /** 工具调用 id。 */
  readonly callId: string;
  /** 工具名。 */
  readonly name: string;
  /** 参数 JCS 摘要（SHA-256 hex；指纹循环检测用）。 */
  readonly argsDigest: string;
  /** 执行结果（tool_result 配对后回填；未配对为 undefined）。 */
  readonly ok?: boolean | undefined;
}

/** 事件流 fold 出的轨迹投影（run 层 = 单会话单任务的有序工具调用）。 */
export interface Trajectory {
  /** 会话 id（事件流来源）。 */
  readonly sessionId: string | undefined;
  /** 有序工具调用投影。 */
  readonly calls: readonly TrajectoryCall[];
}

/** 轨迹规则四件套（M101；全部可选——缺省档见各字段注释）。 */
export interface TrajectoryRulesOptions {
  /** 步数上界（工具调用次数）；缺省 undefined = 不检查。 */
  readonly maxSteps?: number | undefined;
  /** 工具白名单（调用名单独检查）；缺省 undefined = 不检查。 */
  readonly toolWhitelist?: readonly string[] | undefined;
  /**
   * 调用指纹循环阈值：同 name + 同参数摘要的调用**重复次数**超过该值即命中
   * （LangSmith/Arize 共识：指纹循环检测优于单纯步数上限）。未传 = 不检查
   * （absent ≠ 启用——脚本层缺省 3）。
   */
  readonly loopRepeatThreshold?: number | undefined;
  /** 错误率上界（失败 tool_result 占比，0–1）；缺省 undefined = 不检查。 */
  readonly maxErrorRate?: number | undefined;
}

/** 单条检查结论（agentevals 同构 schema：{key, score, comment}）。 */
export interface TrajectoryFinding {
  /** 检查项标识（steps / tool-whitelist / loop-fingerprint / error-rate）。 */
  readonly key: string;
  /** 1 = 通过；0 = 违规。 */
  readonly score: number;
  /** 人读说明（含实测数字）。 */
  readonly comment: string;
}

/** 轨迹评测结论。 */
export interface TrajectoryVerdict {
  /** 逐项结论（未启用的检查项不出现在 findings——absent ≠ 0）。 */
  readonly findings: readonly TrajectoryFinding[];
  /** 全部启用项通过为 true。 */
  readonly passed: boolean;
  /** 轨迹中的工具调用总数（0 = 空轨迹——如实呈现，不假装评过）。 */
  readonly calls: number;
}

/**
 * 确定性轨迹评测器（M101）：审计事件流（唯一事实源）fold 成 run 层轨迹，再按
 * **规则四件套**打分——步数上界 / 工具白名单 / 调用指纹循环检测 / 错误率上界。
 *
 * 口径对齐 2026 业界分层评测共识（LangSmith trajectory-evals / agentevals / Openlayer）：
 * 规则型检查对 100% 轨迹确定性执行（零凭据、零模型调用），LLM-judge 抽样留给宿主
 * （模型中立）。参考轨迹匹配（strict/unordered/subset/superset 组合子）列 R15。
 *
 * fold 是**纯函数**：同事件流恒同轨迹（L1 重放等价的自然推论）；指纹用 JCS 规范化
 * 摘要（与审计链同源），参数键序/空白不敏感。
 */
export class TraceFold {
  /** 纯静态类：禁止实例化。 */
  private constructor() {}

  /**
   * 把会话事件流 fold 成 run 层轨迹投影。
   *
   * 只消费 `tool_call` / `tool_result` 两类事件的稳定字段（payload 形状不合即跳过——
   * 事件流是追加式事实源，畸形行如实跳过不抛，评测不因单行噪声崩溃）。
   * @param events 会话事件流（按序）。
   * @returns 轨迹投影（calls 有序；result 按 callId 配对回填 ok）。
   */
  public static fold(events: readonly SessionEvent[]): Trajectory {
    const calls: TrajectoryCall[] = [];
    const okByCallId = new Map<string, boolean>();
    for (const event of events) {
      const payload = event.payload as Record<string, unknown> | undefined;
      if (payload === undefined || payload === null) continue;
      if (event.type === 'tool_call') {
        const callId = typeof payload['callId'] === 'string' ? payload['callId'] : undefined;
        const name = typeof payload['name'] === 'string' ? payload['name'] : undefined;
        if (callId === undefined || name === undefined) continue;
        calls.push({
          callId,
          name,
          argsDigest: AatHashing.sha256Jcs(payload['args'] ?? null),
        });
        continue;
      }
      if (event.type === 'tool_result') {
        const callId = typeof payload['callId'] === 'string' ? payload['callId'] : undefined;
        if (callId === undefined) continue;
        okByCallId.set(callId, payload['ok'] === true);
      }
    }
    const enriched = calls.map((call) => {
      const ok = okByCallId.get(call.callId);
      return ok === undefined ? call : { ...call, ok };
    });
    return {
      sessionId: events[0]?.sessionId,
      calls: enriched,
    };
  }
}

/** 规则四件套评估器（纯静态）。 */
export class TrajectoryRules {
  /** 纯静态类：禁止实例化。 */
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
          ? KernelTexts.get('trajectoryScorer.steps.exceeded', { arg0: String(total), arg1: String(options.maxSteps) })
          : KernelTexts.get('trajectoryScorer.steps.ok', { arg0: String(total), arg1: String(options.maxSteps) }),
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
            ? KernelTexts.get('trajectoryScorer.whitelist.ok', { arg0: String(total) })
            : KernelTexts.get('trajectoryScorer.whitelist.violated', {
                arg0: [...new Set(violations.map((call) => call.name))].join(', '),
              }),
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
            ? KernelTexts.get('trajectoryScorer.loop.ok', { arg0: String(threshold) })
            : KernelTexts.get('trajectoryScorer.loop.violated', {
                arg0: loops
                  .map(([fingerprint, count]) => `${fingerprint.slice(0, 24)}…×${count}`)
                  .join(', '),
              }),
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
          ? KernelTexts.get('trajectoryScorer.errorRate.exceeded', {
              arg0: rate.toFixed(2),
              arg1: String(failures),
              arg2: String(results.length),
              arg3: String(options.maxErrorRate),
            })
          : KernelTexts.get('trajectoryScorer.errorRate.ok', {
              arg0: rate.toFixed(2),
              arg1: String(failures),
              arg2: String(results.length),
              arg3: String(options.maxErrorRate),
            }),
      });
    }
    return {
      findings,
      passed: findings.every((finding) => finding.score === 1),
      calls: total,
    };
  }
}

/** 参考轨迹匹配档位（M102，agentevals `TrajectoryMatchEvaluator` 同构四档）。 */
export type TraceMatchMode = 'strict' | 'unordered' | 'subset' | 'superset';

/** 工具参数比对档位（与 match mode 独立可配）。 */
export type TraceArgsMatchMode = 'exact' | 'ignore';

/** 参考轨迹中的单次调用（expected 文件形状：`{ calls: [{name, args?}] }`）。 */
export interface ExpectedCall {
  /** 参考工具名。 */
  readonly name: string;
  /** 参考参数（argsMatch=exact 时参与比对；缺省视为 ignore）。 */
  readonly args?: unknown;
}

/** 参考轨迹（expected 文件反序列化形状）。 */
export interface ExpectedTrajectory {
  /** 参考调用序列（按时间序）。 */
  readonly calls: readonly ExpectedCall[];
}

/** 匹配选项。 */
export interface TraceMatchOptions {
  /** 匹配档位（缺省 strict）。 */
  readonly mode?: TraceMatchMode | undefined;
  /** 参数比对档位（缺省 ignore——只比工具名）。 */
  readonly argsMatch?: TraceArgsMatchMode | undefined;
  /** 按工具名覆盖参数比对档位（工具名 → 档位；覆盖全局 argsMatch）。 */
  readonly argsMatchOverrides?: Readonly<Record<string, TraceArgsMatchMode>> | undefined;
}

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
  /** 纯静态类：禁止实例化。 */
  private constructor() {}

  /**
   * 评实际轨迹对参考轨迹的匹配度。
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
    const argsOf = (call: ExpectedCall): string | undefined => {
      const wantsArgs =
        (options.argsMatchOverrides?.[call.name] ?? options.argsMatch ?? 'ignore') === 'exact';
      return wantsArgs ? AatHashing.sha256Jcs(call.args ?? null) : undefined;
    };
    const expectedCalls = expected.calls.map((call) => ({
      name: call.name,
      ...(argsOf(call) !== undefined ? { argsDigest: argsOf(call) as string } : {}),
    }));
    const actualCalls = trajectory.calls.map((call) => ({
      name: call.name,
      ...(call.argsDigest !== undefined && argsOf({ name: call.name, args: null }) !== undefined
        ? { argsDigest: call.argsDigest }
        : {}),
    }));
    // 参数比对开启的工具：实际侧摘要必须与参考摘要相等（按多重集合计数比对）。
    const argSensitive = expectedCalls.some((call) => call.argsDigest !== undefined);
    const actualKeyed = actualCalls.map((call) => {
      const reference = expectedCalls.find((candidate) => candidate.name === call.name);
      if (reference === undefined) return { name: call.name, argsDigest: undefined };
      return reference.argsDigest !== undefined
        ? { name: call.name, argsDigest: call.argsDigest }
        : { name: call.name, argsDigest: undefined };
    });
    let matched: boolean;
    let comment: string;
    const namesEqual = (left: readonly { name: string }[], right: readonly { name: string }[]): boolean =>
      left.length === right.length && left.every((call, index) => call.name === right[index]?.name);
    if (mode === 'strict') {
      matched =
        namesEqual(actualKeyed, expectedCalls) &&
        (!argSensitive || actualKeyed.every((call, index) => call.argsDigest === expectedCalls[index]?.argsDigest));
      comment = matched
        ? KernelTexts.get('trajectoryMatch.strict.ok', { arg0: String(actualKeyed.length) })
        : KernelTexts.get('trajectoryMatch.strict.violated', {
            arg0: actualKeyed.map((call) => call.name).join('→'),
            arg1: expectedCalls.map((call) => call.name).join('→'),
          });
    } else if (mode === 'unordered') {
      const actualNames = [...actualKeyed.map((call) => call.name)].sort();
      const expectedNames = [...expectedCalls.map((call) => call.name)].sort();
      matched = namesEqual(
        actualNames.map((name) => ({ name })),
        expectedNames.map((name) => ({ name })),
      );
      comment = matched
        ? KernelTexts.get('trajectoryMatch.unordered.ok', { arg0: String(actualNames.length) })
        : KernelTexts.get('trajectoryMatch.set.violated', {
            arg0: actualNames.join(','),
            arg1: expectedNames.join(','),
          });
    } else if (mode === 'subset') {
      const extra = actualKeyed.filter((call) => {
        const at = expectedCalls.findIndex((candidate) => candidate.name === call.name);
        if (at === -1) return true;
        expectedCalls.splice(at, 1);
        return false;
      });
      matched = extra.length === 0;
      comment = matched
        ? KernelTexts.get('trajectoryMatch.subset.ok', { arg0: String(actualKeyed.length) })
        : KernelTexts.get('trajectoryMatch.subset.violated', {
            arg0: [...new Set(extra.map((call) => call.name))].join(', '),
          });
    } else {
      const pending = [...expectedCalls];
      const missing = pending.filter((reference) => {
        const at = actualKeyed.findIndex((call) => {
          if (call.name !== reference.name) return false;
          if (reference.argsDigest !== undefined && call.argsDigest !== undefined) {
            return call.argsDigest === reference.argsDigest;
          }
          return true;
        });
        if (at !== -1) actualKeyed.splice(at, 1);
        return at === -1;
      });
      matched = missing.length === 0;
      comment = matched
        ? KernelTexts.get('trajectoryMatch.superset.ok', { arg0: String(expectedCalls.length) })
        : KernelTexts.get('trajectoryMatch.superset.violated', {
            arg0: [...new Set(missing.map((call) => call.name))].join(', '),
          });
    }
    return {
      key: 'trajectory-match',
      score: matched ? 1 : 0,
      comment,
    };
  }
}
