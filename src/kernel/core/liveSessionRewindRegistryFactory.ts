import type { HostLogger } from '../../contracts/ports/host/hostLogger.ts';
import { LiveSessionRewindRegistry } from './liveSessionRewindRegistry.ts';

/**
 * 回卷登记表的持有者：按 scope 对象共享一份 registry（阶段2步骤4子项2）。
 *
 * 为什么是实例类：静态可变字段 + `reset()` 测试后门让并行 Runtime 共享隐藏状态，
 * 测试靠改静态字段取得隔离。本类把 WeakMap 降为实例字段，由组合根持有；
 * 需要隔离的装配/测试各自 `new` 一个 factory，互不干扰。
 *
 * - **持有者**：本 factory 实例（组合根创建并持有，随 Runtime 生命周期存活）。
 * - **释放者**：scope 对象被 GC 时 WeakMap 自动丢弃条目（scope 通常是 storage 实例）；
 *   factory 不持有 scope 强引用，无 close——无资源需显式释放。
 * - **共享语义**：同一 scope 必得同一 registry——checkpoint 工具与在跑会话必须看到同一份
 *   内存事件源，否则回滚只改磁盘、下一步 write-behind 把回滚覆盖回去。
 */
export class LiveSessionRewindRegistryFactory {
  private readonly scopes = new WeakMap<object, LiveSessionRewindRegistry>();
  /** 非对象 scope（如未注入 storage 的测试夹具）的兜底 key——等价原静态入口的默认 scope。 */
  private readonly defaultScope: object = {};

  /**
   * 取 scope 对应的 registry；不存在则创建并登记（同一 scope 恒得同一实例）。
   * 非对象 scope 回退到 factory 自身的默认 key（WeakMap 不接受基本类型/undefined 作 key）。
   */
  public forScope(scope: object | undefined, diagnostics?: Pick<HostLogger, 'warn'>): LiveSessionRewindRegistry {
    const key = typeof scope === 'object' && scope !== null ? scope : this.defaultScope;
    let registry = this.scopes.get(key);
    if (registry === undefined) {
      registry = new LiveSessionRewindRegistry(diagnostics);
      this.scopes.set(key, registry);
    }
    return registry;
  }
}

/**
 * 进程级共享 factory（显式共享基础设施）；作用域弱引用按 storage 对象共享。
 *
 * owner=组合根；释放=scope 对象 GC 时 WeakMap 自动清理；失效条件=进程退出。
 * 缺省注入用它，兼容不显式装配 factory 的直接构造夹具（零行为变更）；组合根/测试可注入
 * 独立 factory 实现并行 Runtime 隔离。测试不再写静态字段或调用 reset。
 */
export const sharedRewindRegistryFactory = new LiveSessionRewindRegistryFactory();
