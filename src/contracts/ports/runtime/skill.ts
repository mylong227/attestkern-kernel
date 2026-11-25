/**
 * @beta
 * 技能端口：六边形端口体系中技能的来源与组合面。
 * 实现可注册/匹配技能，并提供燧-1 莫尔转角组合算子（composeByTwist）。
 *
 * 2026-10-11：类型从**实现层的再导出桶**（`../../skill/skill.js`）改为直连 `ports/skill/*`。
 * 那几个类型本来就住在 ports 里（`skill/skill.ts` 只是一层 `export type … from` 桶），
 * 端口却绕道实现文件去取它们 —— 这正是 `architectureGate` 的 `ports→实现层` 规则要拦的形状，
 * 也是本仓 G25 记录的同一类"类型已在 ports、调用点却绕道"的老毛病。
 */

export type { MoireMeta } from '../skill/moireMeta.ts';
export type { MoireOptions } from '../skill/moireOptions.ts';
export type { SkillPort } from "./skill/skillPort.ts";
