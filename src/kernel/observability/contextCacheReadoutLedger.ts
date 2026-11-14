import type {
  ContextCacheReadout,
  ContextCacheReadoutStore,
} from '../../contracts/ports/composition/contextCacheReadout.ts';

/**
 * 上下文缓存读数台账（M64）：内核级**单槽最新值**存放（`Agent` 回合收尾写、
 * `KernelSentinel` context 分区读）。
 *
 * 为什么只留最新：哨兵是「当前健康」的观测面，不是历史序列——历史面是事件流
 * （usage/model 事件已逐步落盘，M8 起即一等公民）；双份历史是冗余（本仓「无冗余」纪律）。
 */
export class ContextCacheReadoutLedger implements ContextCacheReadoutStore {
  /** 最新读数（单槽；覆盖式）。 */
  private latestReadout: ContextCacheReadout | undefined;

  /** 纯实例类（有状态），无静态成员。 */
  public constructor() {}

  /**
   * 记录一次读数（覆盖式；浅拷贝入账，不持有调用方对象引用）。
   * @param readout 读数。
   * @returns 无返回值。
   */
  public record(readout: ContextCacheReadout): void {
    this.latestReadout = { ...readout };
  }

  /**
   * 最近一次读数。
   * @returns 读数；从未记录为 undefined。
   */
  public latest(): ContextCacheReadout | undefined {
    return this.latestReadout;
  }
}
