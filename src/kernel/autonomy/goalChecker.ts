import type { ModelMessage, ModelPort } from '../../contracts/ports/model/model.ts';
import { HarnessTexts } from '../util/harnessTexts.ts';
import { ReasoningBudget } from '../util/reasoningBudget.ts';

/**
 * @beta
 * 目标达成判定结果。
 */
export interface GoalCheck {
  /** 是否已完全达成可验证目标。 */
  readonly achieved: boolean;
  /** 模型给出的原始判断文本（用于审计 / 调试）。 */
  readonly raw: string;
}

/** 达成判定的机械证据（VER-03）：先由代码否掉“没有成功工具”的回合，再让模型判语义。 */
export interface GoalCheckContext {
  /** 机械证据是否通过；false 时**不调用模型**，直接判未达成（fail-closed）。 */
  readonly mechanicallyVerified?: boolean | undefined;
  /** 可复核的成功工具清单（作为模型判定的证据）。 */
  readonly evidence?: string | undefined;
}

/**
 * @beta
 * 目标达成判定器：用模型判断「给定目标下，最近一轮产出是否已完全达成可验证目标」。
 *
 * 判据保守：仅当模型输出显式含 YES 且不含 NO 才视为达成，否则视为未达成——
 * 宁可多跑几轮，也不因模型一句含糊的「完成」提前终止（自主循环里过早停止比多花几轮更危险）。
 */
export class GoalChecker {
  public constructor(private readonly model: ModelPort) {}

  /**
   * 判定目标是否达成。
   * @param goal 目标描述
   * @param progress 最近一轮的产出/进展文本
   * @returns 达成判定（YES/NO + 模型原话）
   */
  public async check(
    goal: string,
    progress: string,
    context?: GoalCheckContext,
  ): Promise<GoalCheck> {
    if (context?.mechanicallyVerified === false) {
      return {
        achieved: false,
        raw: HarnessTexts.goal('mechanicalFailure'),
      };
    }
    const evidence =
      context?.evidence === undefined || context.evidence === ''
        ? ''
        : HarnessTexts.goal('evidenceSection', { evidence: context.evidence });
    const messages: ModelMessage[] = [
      { role: 'system', content: HarnessTexts.goal('checkerSystem') },
      {
        role: 'user',
        content: HarnessTexts.goal('checkerUser', {
          goal,
          progress: progress === '' ? HarnessTexts.goal('noProgress') : progress,
          evidence,
        }),
      },
    ];
    const output = await this.model.generate({
      messages,
      tools: [],
      role: 'goal',
      reasoningEffort: ReasoningBudget.auxiliary('goal', undefined),
      maxOutputTokens: 800,
    });
    const raw = (output.text ?? '').trim();
    return { achieved: GoalChecker.parseAchieved(raw), raw };
  }

  /**
   * @beta
   * 从模型文本解析达成度：**必须以 YES 开头**（2026-11-07 审计 P1-56）。
   *
   * 旧实现只做 `\byes\b` 子串匹配——任何在理由/引文里出现 "YES" 的文本（例如模型复述
   * 前序产出里的 "YES"）都会被判达成。提示词已要求「只输出一行：YES 或 NO」，故按首词
   * 严格解析；首行含否定也判未达成（保守，避免过早停止）。
   */
  public static parseAchieved(text: string): boolean {
    const normalized = text
      .trim()
      .replace(/^```[a-z]*\s*/iu, '')
      .trim();
    const head = /^([A-Za-z]+)/u.exec(normalized)?.[1]?.toLowerCase();
    if (head !== 'yes') {
      return false;
    }
    const firstLine = normalized.split(/\r?\n/u)[0] ?? '';
    // 首行的否定修饰（not / n't / 未 / 不 / 否）⇒ 未达成。
    return !/(\bnot\b|n't|未|不|否)/iu.test(firstLine);
  }
}
