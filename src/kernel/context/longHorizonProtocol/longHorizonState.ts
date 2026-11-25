import type { LongHorizonFeature } from "./longHorizonFeature.ts";

/** 一次读取得到的状态快照（缺失/损坏也返回可用对象，不抛）。 */
export interface LongHorizonState {
  /** 任务 slug。 */
  readonly slug: string;
  /** 任务目录绝对路径（未初始化时是「将会创建」的路径）。 */
  readonly taskDir: string;
  /** 任务标题（首条提示的首行）。 */
  readonly title: string;
  /** 任务验证命令（未配置时为 undefined）。 */
  readonly verifyCommand: string | undefined;
  /** 功能清单（缺失/损坏时为空数组）。 */
  readonly features: readonly LongHorizonFeature[];
  /** `features.json` 是否存在且解析成功。 */
  readonly initialized: boolean;
  /** `features.json` 是否存在但内容损坏（`ensure()` 会备份并重建）。 */
  readonly corrupt: boolean;
  /** `progress.md` 当前字节数（缺失为 0）。 */
  readonly progressBytes: number;
}
