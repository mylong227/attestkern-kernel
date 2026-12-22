import { AttestError, ErrorCode } from '../../../contracts/errors/attestError.ts';
import { RepoMapContextEngine } from './repoMapContextEngine.ts';

/**
 * repo-map 引擎池（进程级共享基础设施的**实例形态**）。
 *
 * ## 为什么是「实例类 + 具名共享实例」而不是静态类
 *
 * `RepoMapContextEngine` 的全部价值都在进程内长寿命缓存上：全仓语料索引实测 8.6s 量级、
 * 语义索引与结果 memo 同理。旧实现 `RepoMapEngineProvider` 用 `static shared` + `static users`
 * 持有它，靠 `static reset()` 做测试隔离——这违反 ADR-003 §5：可变状态没有显式 owner，
 * 测试必须写全局静态字段。本类把两块可变状态降为**实例字段**，共享实例由本文件底部具名导出
 * （与 `configBuilder` 等具名共享实例同型），构造可注入 engine 工厂，测试用独立池隔离。
 *
 * ## 共享的生命周期与一致性（ADR-003 §5 例外）
 *
 * - **owner**：`sharedRepoMapEnginePool` 具名模块实例，进程期间唯一；组合根与子代理装配共用它。
 * - **lifespan**：进程级。缓存生命期 = 进程，而非一次装配/一个子代理——这是 8.6s 收益的前提。
 * - **引用计数**：按 workspace root 累加；最后一个使用者释放时对该 root 调 `clear(root)`。
 *   `retain` 返回的释放闭包幂等，重复调用不再减计数。
 * - **失效条件**：引擎内部三块缓存各有同一性判据（语料按 root + 内容签名、语义索引按语料实例、
 *   memo 按同一语料实例）。共享不会把 A 会话的陈旧结果喂给 B；`clear` 是保守方向。
 * - **close**：进程退出/宿主显式收尾时调用，清全部引用计数与缓存。幂等。
 *
 * 测试不需要也不应调用 `close` 来“重置全局”：用 `new RepoMapEnginePool()` 得到独立池即可。
 */
export class RepoMapEnginePool {
  private engineInstance: RepoMapContextEngine | undefined;
  private readonly users = new Map<string, number>();
  private readonly engineFactory: () => RepoMapContextEngine;
  private closed = false;

  /**
   * @param engineFactory 引擎工厂；缺省懒构造真实引擎。测试可注入 fake 以隔离缓存。
   */
  public constructor(engineFactory: () => RepoMapContextEngine = () => new RepoMapContextEngine()) {
    this.engineFactory = engineFactory;
  }

  /**
   * 取本池持有的引擎（懒构造，首次取用时创建，此后恒同实例）。
   * @returns 本池唯一的 `RepoMapContextEngine`。
   */
  public engine(): RepoMapContextEngine {
    if (this.closed) throw new AttestError(ErrorCode.NOT_READY, '工作区索引池已关闭');
    this.engineInstance ??= this.engineFactory();
    return this.engineInstance;
  }

  /**
   * 取得一个 workspace root 的引用，返回释放闭包。
   *
   * 仅当传入的 `engine` 确为本池持有的引擎时计数（与旧 `retain` 的 `engine !== owned` 判据一致：
   * 测试注入的 fake 引擎/未配置 repo-map 时为 no-op）。`retain` 语义是**获取**，调用方必须在
   * 生命周期结束时调用返回的释放闭包（组合根在 `Runtime.dispose` 中如此做）。
   *
   * @param engine 待引用的引擎（须为本池引擎，否则 no-op）。
   * @param root workspace 根目录。
   * @returns 幂等的释放闭包。
   */
  public retain(engine: unknown, root: string): () => void {
    if (this.closed) throw new AttestError(ErrorCode.NOT_READY, '工作区索引池已关闭');
    if (this.engineInstance === undefined || engine !== this.engineInstance) return () => undefined;
    this.users.set(root, (this.users.get(root) ?? 0) + 1);
    let released = false;
    return (): void => {
      if (released || this.closed) return;
      released = true;
      const remaining = (this.users.get(root) ?? 1) - 1;
      if (remaining > 0) {
        this.users.set(root, remaining);
      } else {
        this.users.delete(root);
        this.engine().clear(root);
      }
    };
  }

  /**
   * 关闭本池：清空引用计数并硬清全部缓存（幂等）。
   *
   * 宿主进程收尾时调用的显式 owner 操作；测试隔离请使用独立实例，不要靠它“重置全局”。
   * @returns 无返回值。
   */
  public close(): void {
    if (this.closed) return;
    this.closed = true;
    this.users.clear();
    const engine = this.engineInstance;
    this.engineInstance = undefined;
    engine?.clear();
  }
}

/**
 * 进程级共享 repo-map 引擎池（ADR-003 §5 批准的共享基础设施）。
 *
 * 由 `memoryStackAssembler` / `subagentRuntimeFactory` / `Runtime` 三处装配共用；
 * 每个装配点只依赖本具名实例，不再依赖静态可变字段或 reset 后门。
 */
export const sharedRepoMapEnginePool = new RepoMapEnginePool();
