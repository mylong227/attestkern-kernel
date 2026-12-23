import type { ModelMessage } from '../../../contracts/ports/model/model.ts';
import type { ToolDefinition } from '../../../contracts/ports/tool/tool/toolDefinition.ts';
import { PrefixStability } from '../../../foundation/prefixStability.ts';
import type { HostLogger } from '../../../contracts/ports/host/hostLogger.ts';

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
 *
 * M88 tools 面：provider 的序列化 prompt 中 **tools 位于 system 与全部消息之前**——tools
 * 数组抖动（工具暴露计划逐请求重算）会让 provider 前缀从第 0 字节断裂，而消息复用率照样报
 * 高值（旧口径的最大失真源）。本类对 tools 也测相邻复用率，与消息复用率**分开输出**，
 * 让「messages 稳定、tools 断裂」这类失效可归因。tools 未给（无基准/无变化）时不更新。
 */
export class ContextPrefixMeter {
  /** 上一次请求的逐消息序列化片段。 */
  private lastSerialized: readonly string[] | undefined;
  /** 上一次测得的复用率（0–1）；首次请求为 undefined。 */
  private lastRatio: number | undefined;
  /** 上一次请求的 tools 序列化串（tools 未参与测量时为 undefined）。 */
  private lastToolsSerialized: string | undefined;
  /** 上一次测得的 tools 复用率（0–1）；未测量为 undefined。 */
  private lastToolsRatio: number | undefined;
  /** 消息对象 → 它的 JSON 片段（随消息对象一起回收）。 */
  private readonly serialized = new WeakMap<object, string>();

  /**
   * 测量本轮请求相对上一条请求的前缀复用率（并记 debug 指标）。
   * @param messages 本轮组装完成、即将发给模型的消息。
   * @param tools 本轮请求的工具定义（M88：可选；给了才测 tools 前缀复用率）。
   * @returns 无返回值。
   */
  public measure(messages: readonly ModelMessage[], tools?: readonly ToolDefinition[], diagnostics?: Pick<HostLogger, 'debug'>): void {
    const current = messages.map((message) => this.serialize(message));
    const previous = this.lastSerialized;
    this.lastSerialized = current;
    this.measureTools(tools);
    if (previous === undefined) {
      // 复用率是「相对上一条请求」的量，没有基准时留着上一步的值就是错读数。
      this.lastRatio = undefined;
      return;
    }
    // 先四舍五入再同时用于日志与快照：两处口径必须逐位一致（否则面板与日志各说各话）。
    const reuse = Number(ContextPrefixMeter.prefixReuseOfParts(previous, current).toFixed(4));
    this.lastRatio = reuse;
    diagnostics?.debug('context.prefix_reuse', {
      reuse,
      ...(this.lastToolsRatio !== undefined ? { toolsReuse: this.lastToolsRatio } : {}),
      messages: messages.length,
      previousChars: ContextPrefixMeter.serializedLength(previous),
      currentChars: ContextPrefixMeter.serializedLength(current),
    });
  }

  /**
   * 最近一次测得的消息前缀复用率。
   * @returns 0–1；首次请求或尚未测量时为 undefined。
   */
  public get ratio(): number | undefined {
    return this.lastRatio;
  }

  /**
   * 最近一次测得的 tools 前缀复用率（M88）。
   * @returns 0–1；tools 未参与测量（首次请求/调用方未传）时为 undefined。
   */
  public get toolsRatio(): number | undefined {
    return this.lastToolsRatio;
  }

  /**
   * 测量 tools 数组的相邻前缀复用率（tools 序列化是单串，无逐片段结构）。
   * @param tools 本轮请求的工具定义；undefined = 本请求未带 tools（不更新基准）。
   * @returns 无返回值。
   */
  private measureTools(tools: readonly ToolDefinition[] | undefined): void {
    if (tools === undefined) {
      return;
    }
    const json = JSON.stringify(tools);
    const previous = this.lastToolsSerialized;
    this.lastToolsSerialized = json;
    if (previous === undefined) {
      this.lastToolsRatio = undefined;
      return;
    }
    this.lastToolsRatio = Number(
      (PrefixStability.commonPrefixLength(previous, json) / previous.length).toFixed(4),
    );
  }

  /**
   * 取单条消息的 JSON 片段（同一对象只序列化一次）。
   *
   * M92 二轮 review：**剥离 `images` / `files` 字段**——它们的 base64 体量可达单张数 MB，
   * 计量器按会话常驻（`SessionPrefixMeterRegistry`），64 会话 × 多模态消息会造成数百 MB
   * 级驻留（与 M90「所有缓存有上界」纪律冲突）。前缀比对只需文本面：剥离后复用率是
   * 「文本面前缀复用」代理指标（多模态体的稳定性本就由 base64 逐字节决定，文本面变化
   * 是唯一可归因的本机信号）。口径注记：与真实请求字节的对应在多模态消息处不逐字节，
   * 纯文本会话不受影响。
   * @param message 单条模型消息。
   * @returns 剥离多模态负载后的 `JSON.stringify(message)`。
   */
  private serialize(message: ModelMessage): string {
    const cached = this.serialized.get(message);
    if (cached !== undefined) {
      return cached;
    }
    const { images: _images, files: _files, ...textOnly } = message as ModelMessage & {
      images?: unknown;
      files?: unknown;
    };
    const json = JSON.stringify(textOnly);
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
      const before = previous[i]!;
      const after = current[i]!;
      if (before !== after) {
        common += PrefixStability.commonPrefixLength(before, after);
        return common / total;
      }
      common += before.length;
      const previousHasNext = i < previous.length - 1;
      const currentHasNext = i < current.length - 1;
      if (previousHasNext !== currentHasNext) {
        return common / total;
      }
      common += 1;
    }
    if (previous.length === 0 && current.length === 0) {
      common += 1;
    }
    return common / total;
  }
}
