import type { SubagentTreePort } from '../../contracts/ports/subagent/subagentTreePort.ts';

/**
 * 子代理父子树（alpha.21）：内核默认实现，也可由宿主直接实例化后注入
 * `OmniHarnessConfig.subagentTree`，从而在编队面查询运行中子会话。
 *
 * 限界策略与 `SubagentOrchestrator` 内联树一致：父会话最多保留
 * {@link SubagentTree.MAX_CHILDREN_PER_PARENT} 个子会话，超出丢最旧；
 * `callId` 映射同样按 FIFO 上限淘汰，避免长时运行进程无界增长。
 */
export class SubagentTree implements SubagentTreePort {
  /** 单父会话保留的子会话上限（与编排器内联树同值）。 */
  public static readonly MAX_CHILDREN_PER_PARENT = 50;

  /** 单次工具调用映射上限（防长时进程累积）。 */
  public static readonly MAX_CALL_LINKS = 2000;

  /** parent → 子会话 id（按登记顺序）。 */
  private readonly children = new Map<string, string[]>();

  /** callId → 子会话 id（按登记顺序，超限淘汰最旧）。 */
  private readonly calls = new Map<string, string>();

  /**
   * @param maxChildrenPerParent 单父会话保留上限（缺省 50；正整数）
   */
  public constructor(
    private readonly maxChildrenPerParent: number = SubagentTree.MAX_CHILDREN_PER_PARENT,
  ) {}

  /** @inheritdoc */
  public link(parentSessionId: string, childSessionId: string, callId?: string): void {
    const list = this.children.get(parentSessionId) ?? [];
    const next = [...list, childSessionId];
    while (next.length > this.maxChildrenPerParent) next.shift();
    this.children.set(parentSessionId, next);
    if (callId !== undefined) {
      this.calls.set(callId, childSessionId);
      while (this.calls.size > SubagentTree.MAX_CALL_LINKS) {
        const oldest = this.calls.keys().next().value;
        if (oldest === undefined) break;
        this.calls.delete(oldest);
      }
    }
  }

  /** @inheritdoc */
  public childrenOf(parentSessionId: string): readonly string[] {
    return [...(this.children.get(parentSessionId) ?? [])];
  }

  /** @inheritdoc */
  public childOfCall(callId: string): string | undefined {
    return this.calls.get(callId);
  }
}
