import type { ModelMessage } from '../../contracts/ports/model/model.ts';
import type { CompactionState } from '../../contracts/ports/context/compactionState.ts';
import { COMPACTION_MARKER } from '../../contracts/ports/context/compactionMarker.ts';

/** 单条消息的指纹片段（按消息对象身份缓存；toolCalls 变更即失效）。 */
interface FingerprintSegment {
  readonly role: string;
  readonly content: string;
  readonly toolCallId: string | undefined;
  readonly toolCallsKey: string;
  readonly length: number;
  readonly value: number;
}

/**
 * 压缩状态编解码器（从 `ContextCompactor` 拆出的纯计算部分）。
 *
 * ## 为什么单独成类
 *
 * 压缩器同时管「何时压 / 摘要什么 / 状态怎么序列化」三件事，其中**状态编解码**是纯函数：
 * djb2 前缀指纹、`OMNI_COMPACTION_V1` 游标文本、toolCalls 身份缓存。它与模型调用、预算、
 * 摘要重写无关，却占了压缩器约 100 行；`stepContextBuilder` 也要编码/解码游标。
 * 拆出后压缩器只留编排，编码器可被组装/恢复路径直接复用。
 *
 * ## 确定性
 *
 * `headFingerprint` 必须跨进程一致：JSON 键序由消息构造方保证，本类不再排序。
 */
export class CompactionStateCodec {
  private constructor() {}

  /** 工具调用序列化键缓存（按数组身份；热路径每步复用）。 */
  private static readonly toolCallKeyCache = new WeakMap<object, string>();

  /** 单条消息指纹片段缓存（按消息对象身份）。 */
  private static readonly fingerprintSegments = new WeakMap<ModelMessage, FingerprintSegment>();

  /**
   * djb2 前缀指纹（无第三方依赖、稳定、跨进程一致）。
   * @param messages 前缀消息。
   * @returns 十六进制指纹。
   */
  public static headFingerprint(messages: readonly ModelMessage[]): string {
    let h = 5381;
    for (const message of messages) {
      const toolCallsKey = CompactionStateCodec.toolCallsKeyOf(message.toolCalls);
      const cached = CompactionStateCodec.fingerprintSegments.get(message);
      let segment = cached;
      if (
        segment === undefined ||
        segment.role !== message.role ||
        segment.content !== message.content ||
        segment.toolCallId !== message.toolCallId ||
        segment.toolCallsKey !== toolCallsKey
      ) {
        // toolCalls 必须进指纹——只改工具入参（文本不变）时旧指纹会命中，复用一份
        // 「按旧参数折叠」的摘要，模型会按旧参数继续。args 用 JSON 序列化，
        // 键序由消息构造方保证（跨进程一致性的前提）。
        const s = `${message.role}\u0000${message.content}\u0000${message.toolCallId ?? ''}\u0000${toolCallsKey}`;
        let value = 0;
        for (let i = 0; i < s.length; i++) {
          value = (Math.imul(value, 33) + s.charCodeAt(i)) | 0;
        }
        segment = {
          role: message.role,
          content: message.content,
          toolCallId: message.toolCallId,
          toolCallsKey,
          length: s.length,
          value,
        };
        CompactionStateCodec.fingerprintSegments.set(message, segment);
      }
      h = (Math.imul(h, CompactionStateCodec.pow33(segment.length)) + segment.value) | 0;
    }
    return (h >>> 0).toString(16);
  }

  /**
   * 序列化压缩状态为事件日志文本：标记行 + 摘要正文。
   * 格式：`OMNI_COMPACTION_V1 upTo=<n> hash=<hex>\n<summary>`。
   * @param state 压缩状态。
   * @returns 事件日志文本。
   */
  public static encode(state: CompactionState): string {
    return `${COMPACTION_MARKER} upTo=${String(state.compactedUpTo)} hash=${state.headHash}\n${state.summary}`;
  }

  /**
   * 从事件日志文本解析压缩状态（格式不符返回 undefined，fail-closed）。
   * @param text 事件日志文本。
   * @returns 压缩状态或 undefined。
   */
  public static decode(text: string): CompactionState | undefined {
    const nl = text.indexOf('\n');
    if (nl < 0) {
      return undefined;
    }
    const header = text.slice(0, nl);
    const m = /^OMNI_COMPACTION_V1 upTo=(\d+) hash=([0-9a-f]+)$/u.exec(header);
    if (m === null) {
      return undefined;
    }
    const summary = text.slice(nl + 1);
    if (summary === '') {
      return undefined;
    }
    return {
      compactedUpTo: Number(m[1]),
      headHash: m[2] ?? '',
      summary,
    };
  }

  /** 取 toolCalls 的序列化键（undefined ⇒ 空串；命中身份缓存则零序列化）。 */
  private static toolCallsKeyOf(toolCalls: readonly unknown[] | undefined): string {
    if (toolCalls === undefined) return '';
    const cached = CompactionStateCodec.toolCallKeyCache.get(toolCalls);
    if (cached !== undefined) return cached;
    const key = JSON.stringify(toolCalls);
    CompactionStateCodec.toolCallKeyCache.set(toolCalls, key);
    return key;
  }

  /**
   * 33^n mod 2^32（快速幂；避免为每步建大数组）。
   * @param exponent 指数（非负整数）。
   * @returns 32 位有符号乘数。
   */
  private static pow33(exponent: number): number {
    let result = 1;
    let base = 33;
    let n = exponent;
    while (n > 0) {
      if ((n & 1) === 1) result = Math.imul(result, base) | 0;
      base = Math.imul(base, base) | 0;
      n >>>= 1;
    }
    return result;
  }
}
