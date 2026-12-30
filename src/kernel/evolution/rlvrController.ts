/**
 * RLVR 进化控制器组合器（U4 升格的实质落点）。
 *
 * 把三段原本孤立的能力钉成一条真闭环：
 *   1. TwistDiscoveryEngine（燧-1 莫尔组合，有界发现候选技能）
 *   2. FailClosedEvolutionGate（fail-closed 门禁，可注入「可验证奖励」基准）
 *   3. RlvrLoop（StarPO sample-filter-replay：模型采样代码变体 → 可验证奖励打分 → 绿样本进回放缓冲）
 *
 * 关键桥接：U4 两个孤儿模块（`verifiableReward` 的 skill 型奖励 ↔ `RlvrLoop` 的代码型采样）
 * 通过 `verifiableRewardForCode` 接通——RLVR 的奖励来自「把候选代码写入临时文件后真实编译/测试绿度」，
 * 而非 LLM 主观评判或结构启发式。过门禁的候选还需 RLVR 阶段产生「绿」样本才晋升（fail-closed 否决）。
 *
 * T5 合流（本文件新增）：晋升**不再是门禁直通**——过门禁 + 有绿样本的候选还要过
 * `PromotionAdmission`（多样性闸 → 退火接受），并受 `RewardCoverageMeter` 的**势函数覆盖率
 * fail-closed 闸**约束（覆盖率低于阈值即整轮不晋升，见 `honestNote` 的降级口径）；
 * 每轮把覆盖率体检 / 准入明细 / 失败模式挖掘提案输出为 `evolution.rlvr.*` 观测行。
 *
 * 零第三方依赖；模型采样器 fail-closed（生成失败 → 该样本不参与回放）。
 *
 * @maturity L1 — RLVR 闭环在；Echo Trap 防护未证
 * @maturityEvidence tests/unit/evolutionRlvr.test.ts
 */
import type { ModelPort } from '../../contracts/ports/model/model.ts';
import type { Candidate } from '../../contracts/ports/runtime/evolution.ts';
import type { Skill } from '../../contracts/ports/skill/skill.ts';
import { FailClosedEvolutionGate } from './failClosedEvolutionGate.ts';
import { Benchmark } from './benchmark.ts';
import { ArrayAt } from '../../foundation/arrayAt.ts';
import { HarnessTexts } from '../core/api/messages.ts';
import { log } from '../util/api/logging.ts';
import { BucketedCoverageMeter } from './bucketedCoverageMeter.ts';
import { CascadeReward } from './cascadeReward.ts';
import { EvolutionControllerImpl } from './evolutionControllerImpl.ts';
import { PromotionAdmission } from './promotionAdmission.ts';
import type {
CoverageMeter
} from './rewardCoverageMeter.ts';
import { COVERAGE_THRESHOLD, RewardCoverageMeter } from './rewardCoverageMeter.ts';
import type { RlvrEvolutionOptions } from "./rlvrController/rlvrEvolutionOptions.ts";
import type { CodeCandidate, ReplayBuffer, RlvrSampleContext, RlvrSampler } from './rlvrLoop.ts';
import { InMemoryReplayBuffer, RlvrLoop } from './rlvrLoop.ts';
import { TwistDiscoveryEngine } from './twistDiscoveryEngine.ts';
import { VerifiableReward } from './verifiableReward.ts';

/**
 * RlvrController 相关纯函数工具（C7 收口：原顶层内部函数迁入）。
 */
export class RlvrController {
  /**
   * 从进化候选抽取 RLVR prompt（描述该技能应实现什么）。
   * @param c Candidate
   * @returns string
   */
  public static promptForCandidate(c: Candidate): string {
    const intent = (c.skill.instructions ?? '').slice(0, 240);
    return `Implement a reusable capability named "${c.skill.name}". Intent: ${intent}`;
  }

  /** 从代码块/文本抽取首个 ```lang ... ``` 代码，否则返回原文。 */
  public static extractCodeFence(text: string): string {
    const m = text.match(/```[^\n]*\n([\s\S]*?)```/);
    if (m !== null) return ArrayAt.at(m, 1).trim();
    return text.trim();
  }

  /** 模型后端 RLVR 采样器：对第 index 个候选调用模型生成代码变体（fail-closed：失败返回伪样本）。 */
  public static modelRlvrSampler(model: ModelPort, samplesPerPrompt: number): RlvrSampler {
    return {
      sample(
        prompt: string,
        index: number,
        context?: RlvrSampleContext,
      ): CodeCandidate | undefined | Promise<CodeCandidate | undefined> {
        if (index >= samplesPerPrompt) return undefined;
        // 工况来源（S5 分桶口径）随产物带走：`BucketedCoverageMeter` 由 `meta.source` 取桶键。
        const meta: Record<string, unknown> = {
          prompt,
          ...(context?.source !== undefined ? { source: context.source } : {}),
        };
        return (async (): Promise<CodeCandidate> => {
          try {
            const out = await model.generate({
              messages: [
                {
                  role: 'user',
                  content: HarnessTexts.evolution('rlvrPrompt', { prompt }),
                },
              ],
              tools: [],
            });
            const code = RlvrController.extractCodeFence(out.text ?? '');
            return {
              id: `s${index}`,
              code: code.length > 0 ? code : '// empty generation',
              meta,
            };
          } catch {
            // fail-closed：生成失败 → 伪样本（reward 0，不进回放），不中止整轮。
            return { id: `s${index}`, code: '// generation error', meta };
          }
        })();
      },
    };
  }

  /**
   * 构造带「可验证门禁 + RLVR sample-filter-replay + 准入/覆盖率闸」的进化控制器
   * （U4 真接进进化闭环；T5 起晋升路径经过退火接受与多样性闸）。
   * @param opts 组合选项
   * @returns 控制器 / 回放缓冲 / 体检报告读取口
   */
  public static createRlvrEvolutionController(opts: RlvrEvolutionOptions): RlvrEvolutionBundle {
    const buffer: ReplayBuffer = new InMemoryReplayBuffer();
    const sampler = RlvrController.modelRlvrSampler(opts.model, opts.samplesPerPrompt ?? 8);
    // 覆盖率口径（S5）：分桶取最差桶（缺省关 = 全局口径，与现状逐行为等价）。
    const meter: CoverageMeter =
      opts.bucketedCoverage === true ? new BucketedCoverageMeter() : new RewardCoverageMeter();
    // 级联评估（S4）：静态预检（纯函数）先于 verifyCommand——不过即短路，省一次子进程全量验证。
    // 缺省关（现状路径逐行为等价）；Kernel 路径显式开（`cascade: true`）。
    const verdictFor = VerifiableReward.verifiableVerdictForCode(() => opts.verifyCommand, {
      codeFileExtension: opts.verifyCodeFileExtension,
      executeVerification: opts.executeVerification ?? (async () => undefined),
    });
    const cascade = opts.cascade === true ? new CascadeReward({ inner: verdictFor }) : undefined;
    const probe =
      cascade !== undefined
        ? { verify: (c: CodeCandidate) => cascade.verify(c) }
        : { verify: verdictFor };
    const reward = opts.verifyCommand !== undefined ? meter.wrap(probe) : () => Promise.resolve(0);
    const loop = new RlvrLoop({
      sampler,
      reward,
      buffer,
      samplesPerPrompt: opts.samplesPerPrompt ?? 8,
      minReward: opts.minReward,
    });
    const discovery =
      opts.discovery ??
      new TwistDiscoveryEngine({
        skills: opts.skills,
        compose: opts.compose,
        maxCandidates: opts.maxCandidates ?? 12,
        fieldSize: opts.fieldSize,
      });
    const gate = new FailClosedEvolutionGate({
      // 默认门禁基准：候选技能是否携带复合（莫尔）结构（moireEnergy）；缺省安全旁路由调用方注入更针对性基准。
      benchmark:
        opts.gateBenchmark ??
        ((c: Candidate) => Benchmark.moireEnergy(c.skill, DEFAULT_MOIRE_FIELD_SIZE)),
      minGain: opts.minGain,
    });
    const admission = opts.admission ?? new PromotionAdmission();
    const minCoverage = opts.minCoverage ?? COVERAGE_THRESHOLD;
    // 内层不持晋升回调：只有过了准入与覆盖率闸的候选才由外层触发 onPromote（否则闸只是事后观测）。
    const inner = new EvolutionControllerImpl({
      discovery,
      gate,
      autoRun: opts.autoRun ?? false,
      rlvr: { loop, promptFor: RlvrController.promptForCandidate },
    });
    const controller = new RlvrEvolutionController({
      inner,
      admission,
      meter,
      minCoverage,
      onPromote: opts.onPromote,
    });
    log.info('evolution.rlvr.controller.ready', {
      autoRun: controller.autoRun,
      minCoverage,
      verifyCommand: opts.verifyCommand !== undefined,
      samplesPerPrompt: opts.samplesPerPrompt ?? 8,
      cascade: cascade !== undefined,
      bucketedCoverage: opts.bucketedCoverage === true,
    });
    return { controller, buffer, report: () => controller.report(), cascade };
  }

  /**
   * 默认门禁打分（技能级）：`Benchmark.moireEnergy` @ n=64。
   *
   * 单点口径：ring ④ 门禁的默认基准与 ring ⑥ CRISPR 差异测试的「非回退」尺子**同一把**——
   * 否则「差异测试 = 门禁基准非回退」这句声明会在两个不同空间里各说各话。
   * @returns 技能 → 基准分（0..1）
   */
  public static defaultGateScore(): (skill: Skill) => number {
    return (skill: Skill): number => Benchmark.moireEnergy(skill, DEFAULT_MOIRE_FIELD_SIZE);
  }
}
export type { RlvrCycleReport } from "./rlvrController/rlvrCycleReport.ts";
export type { RlvrEvolutionBundle } from "./rlvrController/rlvrEvolutionBundle.ts";
export { RlvrEvolutionController } from "./rlvrController/rlvrEvolutionController.ts";
export type { RlvrEvolutionOptions } from "./rlvrController/rlvrEvolutionOptions.ts";

import type { RlvrEvolutionBundle } from "./rlvrController/rlvrEvolutionBundle.ts";
import { RlvrEvolutionController } from "./rlvrController/rlvrEvolutionController.ts";

/**
 * 默认门禁基准确的能力场边长。
 *
 * **为什么是 64（原为写死的 32，已知缺陷）**：`moireEnergy` 的判据「单技能 ≈0.28 / 组合 ≈0.45+」
 * 只在 **n=64** 成立——这正是 `moireComposer` 自身的默认场边长（`fieldSize ?? 64`）、两个既有门禁
 * 测试（`evolutionGate` / `evolutionIntegration`）所用的 N，也是 `benchmark.ts` 文档所载的实测量级。
 * 写死 32 时组合技能仅 ≈0.041、增益 ≈0.033（< 默认 minGain 0.05）→ **默认门禁恒不通过、RLVR 阶段
 * 永远到不了**（「端到端未开」的第二块拼图）。此处改为与全局规范尺度一致，而非调整度量本身或阈值。
 */
const DEFAULT_MOIRE_FIELD_SIZE = 64;
