import type { ModelMessage } from '../../contracts/ports/model/model.ts';
import { PrefixStability } from './prefixStability.ts';
import { log } from '../util/logger.ts';

/**
 * 相邻请求前缀复用率测量器（G1b-b）。
 *
 * 前缀缓存能否命中，取决于相邻两次请求的**序列化前缀是否逐字节相同**——这是 prompt cache
 * 命中率唯一可离线测量的代理指标。本类只测、只记，不改变任何消息内容。
 *
 * 口径：`reuse = |commonPrefix| / |上次序列化| ∈ [0,1]`；首次请求无可比对象 ⇒ `undefined`
 * （不猜 0——0 的含义是「前缀被完全改写」，与「没基准」完全不是一回事）。
 *
 * 性能：按消息对象缓存序列化结果（`WeakMap`）。长会话相邻两步的消息绝大多数是同一批对象，
 * 只有新增/改写的消息需要 `JSON.stringify`；不再把全部片段拼成一整串保存/比较。
 */
export class ContextPrefixMeter {
  /** 上一次请求的逐消息序列化片段。 */
  private lastSerialized: readonly string[] | undefined;
  /** 上一次测得的复用率（0–1）；首次请求为 undefined。 */
  private lastRatio: number | undefined;
  /** 消息对象 → 它的 JSON 片段（随消息对象一起回收）。 */
  private readonly serialized = new WeakMap<object, string>();

  /**
   * 测量本轮请求相对上一条请求的前缀复用率（并记 debug 指标）。
   * @param messages 本轮组装完成、即将发给模型的消息。
   * @returns 无返回值。
   */
  public measure(messages: readonly ModelMessage[]): void {
    const current = messages.map((message) => this.serialize(message));
    const previous = this.lastSerialized;
    this.lastSerialized = current;
    if (previous === undefined) {
      // 复用率是「相对上一条请求」的量，没有基准时留着上一步的值就是错读数。
      this.lastRatio = undefined;
      return;
    }
    // 先四舍五入再同时用于日志与快照：两处口径必须逐位一致（否则面板与日志各说各话）。
    const reuse = Number(ContextPrefixMeter.prefixReuseOfParts(previous, current).toFixed(4));
    this.lastRatio = reuse;
    log.debug('context.prefix_reuse', {
      reuse,
      messages: messages.length,
      previousChars: ContextPrefixMeter.serializedLength(previous),
      currentChars: ContextPrefixMeter.serializedLength(current),
    });
  }

  /**
   * 最近一次测得的复用率。
   * @returns 0–1；首次请求或尚未测量时为 undefined。
   */
  public get ratio(): number | undefined {
    return this.lastRatio;
  }

  /**
   * 取单条消息的 JSON 片段（同一对象只序列化一次）。
   * @param message 单条模型消息。
   * @returns `JSON.stringify(message)`。
   */
  private serialize(message: ModelMessage): string {
    const cached = this.serialized.get(message);
    if (cached !== undefined) {
      return cached;
    }
    const json = JSON.stringify(message);
    this.serialized.set(message, json);
    return json;
  }

  /**
   * 计算 `[p1,p2,…]` 拼接后的字符长度（与旧实现 `current.length` 逐位一致）。
   * @param parts 逐消息 JSON 片段。
   * @returns 拼接后长度（含方括号与逗号）。
   */
  private static serializedLength(parts: readonly string[]): number {
    let total = 2;
    for (const part of parts) total += part.length;
    if (parts.length > 1) total += parts.length - 1;
    return total;
  }

  /**
   * 不拼接整串，逐片段算出与 `PrefixStability.prefixReuse('['+prev.join(',')+']', …)`
   * 逐位一致的前缀复用率。
   * @param previous 上一步逐消息片段。
   * @param current 本步逐消息片段。
   * @returns 复用率 ∈ [0,1]。
   */
  private static prefixReuseOfParts(
    previous: readonly string[],
    current: readonly string[],
  ): number {
    const total = ContextPrefixMeter.serializedLength(previous);
    let common = 1;
    const shared = Math.min(previous.length, current.length);
    for (let i = 0; i < shared; i += 1) {
      const before = previous[i] ?? '';
      const after = current[i] ?? '';
      if (before !== after) {
        common += PrefixStability.commonPrefixLength(before, after);
        return total === 0 ? 1 : common / total;
      }
      common += before.length;
      const previousHasNext = i < previous.length - 1;
      const currentHasNext = i < current.length - 1;
      if (previousHasNext !== currentHasNext) {
        return total === 0 ? 1 : common / total;
      }
      common += 1;
    }
    if (previous.length === 0 && current.length === 0) {
      common += 1;
    }
    return total === 0 ? 1 : common / total;
  }
}
