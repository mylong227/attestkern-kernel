import type { LongHorizonProtocolOptions } from '../longHorizonProtocol/longHorizonProtocolOptions.ts';

/** 状态件存储所需的最小输入（与协议选项解耦，便于单测注入）。 */
export interface LongHorizonStateStoreInput {
  /** 任务目录绝对路径（未初始化时为空串）。 */
  readonly directory: string;
  /** slug 是否合法。 */
  readonly valid: boolean;
  /** 任务 slug。 */
  readonly slug: string;
  /** 标题/验证命令/种子功能/可注入时钟。 */
  readonly options: LongHorizonProtocolOptions;
}
