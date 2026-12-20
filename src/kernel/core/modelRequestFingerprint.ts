import { createHash, type Hash } from 'node:crypto';
import type { ModelRequest } from '../../contracts/ports/model/model.ts';
import { Canonical } from '../../foundation/canonical.ts';

/**
 * 模型请求的稳定指纹（R10/D1）：把「发给模型的 prompt 字节」变成一个可比对的指纹。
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
 * 增量计算：相邻两步的请求只追加消息、旧消息是同一批对象（上下文组装器复用已投影前缀），
 * 所以整份请求的 sha256 从上一次停下的状态接着算——唯末条不进状态（动态 system 尾段每步重建、
 * 最新工具结果也会换对象），它与新增消息一起重算；复用前逐个核对「同一对象且自有字段的值没被换掉」
 * （{@link Canonical.sameIdentity}），任何一条不满足就整份重算；两条路径的输出逐字节相同。
 *
 * 状态归属（阶段 2 步骤 3）：前缀缓存持有者是本实例，由 {@link SessionScopedState} 按会话持有；
 * 不再是进程级 `static slots`（跨会话共享、测试靠全局 reset 隔离）。实测缓存命中提速 3.5x–12x
 * （`.tmp/baseline/modelRequestHashBench.log`），故保留增量缓存而非退化成无缓存纯函数。
 */
export class ModelRequestFingerprint {
  /** 最多记住几条请求的前缀（同一会话相邻两步共享一份；LRU 淘汰）。 */
  private static readonly MAX_SLOTS = 4;

  /**
   * 最近几条请求的前缀状态，按首条消息对象分槽（同一会话相邻两步的首条消息是同一对象）。
   * 同步计算、写后即用，不存在两条请求交错复用的问题；只保留最近几条请求的消息对象引用，不累积。
   */
  private slots: readonly {
    readonly key: object;
    readonly elements: readonly unknown[];
    readonly guards: readonly (readonly unknown[])[];
    readonly state: Hash;
  }[] = [];

  /**
   * @param hashFactory 哈希工厂：给定算法名返回可增量 `update` 的哈希对象；缺省为 node:crypto 的 sha256。
   *   测试可注入 fake 验证「构造处可见依赖、不靠静态覆写」；生产路径零参数即原行为。
   */
  public constructor(private readonly hashFactory: (algorithm: string) => Hash = createHash) {}

  /**
   * 请求的稳定哈希（sha256 十六进制，64 字符）。
   * @param request 模型请求（只取 `messages` 与 `tools`，见类文档的口径）。
   * @returns 规范字节串的 sha256 摘要。
   */
  public of(request: ModelRequest): string {
    const messages = request.messages;
    const tools = request.tools;
    // 越出契约的输入（不是数组）：整体走规范序列化，任何输入下都与 canonicalOf 逐字节一致。
    if (!Array.isArray(messages) || !Array.isArray(tools)) {
      return this.hashFactory('sha256').update(this.canonicalOf(request), 'utf8').digest('hex');
    }
    // 末条不进前缀状态（动态尾段 / 最新工具结果每步可能换对象）：稳定前缀长度 = 总数 − 1。
    const stable = Math.max(0, messages.length - 1);
    const keyed = messages[0] !== null && typeof messages[0] === 'object' ? messages[0] : undefined;
    const slot = keyed === undefined ? undefined : this.take(keyed, stable, messages);
    // 前缀失效 ⇒ 整份重算：与整体规范序列化同一种写法（一次 stringify，不逐条喂），只去掉数组的收尾括号。
    // 前缀命中 ⇒ 接着上一次的状态，只喂稳定前缀里新增的消息（每条前面补一个逗号）。
    const hash = slot === undefined
      ? this.hashFactory('sha256').update(`{"messages":${Canonical.stableStringify(messages.slice(0, stable)).slice(0, -1)}`)
      : slot.state.copy();
    const guards: (readonly unknown[])[] = slot === undefined ? messages.slice(0, stable).map(Canonical.identityOf) : [...slot.guards];
    for (let index = guards.length; index < stable; index += 1) {
      hash.update(`,${ModelRequestFingerprint.elementText(messages[index])}`);
      guards.push(Canonical.identityOf(messages[index]));
    }
    // 留下「吃完稳定前缀、还没写收尾括号」的状态：下一次新增的消息前面恰好只差一个逗号。
    if (keyed !== undefined && stable > 0) this.remember({ key: keyed, elements: messages.slice(0, stable), guards, state: hash.copy() });
    for (let index = stable; index < messages.length; index += 1) hash.update(`${index === 0 ? '' : ','}${ModelRequestFingerprint.elementText(messages[index])}`);
    return hash.update(`],"tools":${Canonical.stableStringify(tools)}}`).digest('hex');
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
  public same(a: ModelRequest, b: ModelRequest): boolean {
    return this.canonicalOf(a) === this.canonicalOf(b);
  }

  /**
   * 请求的规范字节串（键排序、剔除 `undefined`；数组保序，顺序即语义）。
   *
   * 之所以公开：判据失败时排障需要看「差在哪一个字节」，而不是只看两个不相等的摘要。
   * @param request 模型请求。
   * @returns 可字节比较的 JSON 串。
   */
  public canonicalOf(request: ModelRequest): string {
    return Canonical.stableStringify({
      messages: request.messages,
      tools: request.tools,
    });
  }

  /**
   * 取出可接着算的前缀：同一首条消息的槽，且本步稳定前缀以它原样开头（逐个身份相同且自有字段未变）。
   * 全有或全无——哈希状态只留在稳定前缀末尾，中途有一条变了就只能整份重算。
   * @param key 本次消息的首条消息对象。
   * @param stable 本步稳定前缀的长度（末条不计入）。
   * @param messages 本次消息。
   * @returns 可接着算的那一槽；不可复用时为 undefined。
   */
  private take(key: object, stable: number, messages: readonly unknown[]): ModelRequestFingerprint['slots'][number] | undefined {
    const slot = this.slots.find((item) => item.key === key);
    if (slot === undefined || slot.elements.length === 0 || slot.elements.length > stable) return undefined;
    for (let index = 0; index < slot.elements.length; index += 1) {
      if (messages[index] !== slot.elements[index]) return undefined;
      if (!Canonical.sameIdentity(slot.guards[index] ?? [], messages[index])) return undefined;
    }
    return slot;
  }

  /** 记下这次的前缀：同一槽续到末尾（最近使用），超出上限时淘汰最久未用的。 */
  private remember(slot: ModelRequestFingerprint['slots'][number]): void {
    this.slots = [...this.slots.filter((item) => item.key !== slot.key), slot]
      .slice(-ModelRequestFingerprint.MAX_SLOTS);
  }

  /**
   * 单个消息的规范 JSON 片段（与它在整体序列化里的写法逐字节相同；undefined / 函数在数组里写作 null）。
   * @param item 消息。
   * @returns JSON 片段。
   */
  private static elementText(item: unknown): string {
    return JSON.stringify(Canonical.canonicalize(item)) ?? 'null';
  }
}
