import { createHash } from 'node:crypto';
import type { ModelRequest } from '../../contracts/ports/model/model.ts';
import { Canonical } from '../context/canonical.ts';

/**
 * 模型请求的稳定哈希（R10/D1）：把「发给模型的 prompt 字节」变成一个可比对的指纹。
 *
 * 判据形状：`of(request)` 落进本步 `model` 事件 payload 的 `requestHash`（可观测事实）；
 * 回滚到检查点后重跑同一步，再取一次 `of(request)` 与历史值比对——**逐字节等价**即成立，
 * 不等即判据变红（含「回滚后被改了一个字」的变异）。
 *
 * 口径（只哈希真正进入 prompt 的字段）：
 *  - 收 `messages` + `tools`：这两项决定模型看到的字节；
 *  - 不收 `signal`（AbortSignal 是进程内对象，每次运行都不同）、`temperature` /
 *    `maxOutputTokens` / `reasoningEffort` / `role` / `responseFormat`：这些是采样与路由旋钮，
 *    改了不改变 prompt 字节；
 *  - key 序无关：序列化走 {@link Canonical.stableStringify}（递归字典序 + 剔除 `undefined`），
 *    同一逻辑请求的不同对象实例（含 JSON 往返、字段书写顺序不同）得到同一串字节。
 *
 * 为什么需要它（原 history/RESEARCH-2026-11J.md §5.3，随 R22 文档清偿退役——git 历史可溯）：事件序 / 投影 / 压缩三层确定性已有判据，
 * 但「回滚到检查点后，下一次发给模型的请求与当时那次等价」此前没有任何端到端判据。
 */
export class ModelRequestHash {
  /** 纯静态类：禁止实例化。 */
  private constructor() {}

  /**
   * 请求的稳定哈希（sha256 十六进制，64 字符）。
   * @param request 模型请求（只取 `messages` 与 `tools`，见类文档的口径）。
   * @returns 规范字节串的 sha256 摘要。
   */
  public static of(request: ModelRequest): string {
    return createHash('sha256')
      .update(ModelRequestHash.canonicalOf(request), 'utf8')
      .digest('hex');
  }

  /**
   * 两个请求的 prompt 字节是否**完全一致**。
   *
   * 刻意直接比规范串而不是比哈希：判据不依赖哈希抗碰撞假设，
   * 「改了一个字也算等价」这种误判在字节层面就不可能发生。
   * @param a 第一个请求。
   * @param b 第二个请求。
   * @returns 规范字节串相等时为 true。
   */
  public static same(a: ModelRequest, b: ModelRequest): boolean {
    return ModelRequestHash.canonicalOf(a) === ModelRequestHash.canonicalOf(b);
  }

  /**
   * 请求的规范字节串（键排序、剔除 `undefined`；数组保序，顺序即语义）。
   *
   * 之所以公开：判据失败时排障需要看「差在哪一个字节」，而不是只看两个不相等的摘要。
   * @param request 模型请求。
   * @returns 可字节比较的 JSON 串。
   */
  public static canonicalOf(request: ModelRequest): string {
    return Canonical.stableStringify({
      messages: request.messages,
      tools: request.tools,
    });
  }
}
