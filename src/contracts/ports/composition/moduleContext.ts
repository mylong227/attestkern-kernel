import type { ServiceKeyLike } from '../runtime/serviceKeyLike.ts';

/**
 * 模块安装上下文（阶段 3 步骤 3.1 纯契约）：组合根在模块贡献安装时提供的只读视图。
 *
 * 设计约束（ADR-001 §1 foundation 归属、AGENTS.md §2/§3、§9.5 步骤 3.1）：
 * - 纯契约、无 I/O、无 env、无具体实现类型 —— 属 foundation 逻辑归属，
 *   物理上暂驻 `contracts/ports/composition`（尚无 `src/foundation/` 目录，不建空壳）；
 * - 端口访问按**泛型令牌** `ServiceKeyLike<T>` 取，令牌决定返回类型，不用字符串 map 隐藏依赖；
 * - `config` 是启动期冻结的配置快照（按 slice id 分组），模块只读、不在运行时重解析。
 *
 * 阶段 3.2–3.4 的模块安装器经此上下文消费端口；骨架阶段只定义 typed 访问入口。
 */
export interface ModuleContext {
  /** 启动期冻结的配置快照（按 config slice id 分组，只读）。 */
  readonly config: Readonly<Record<string, unknown>>;
  /** 按强类型端口令牌取已装配端口；令牌决定返回类型，缺失由实现 fail-closed。 */
  readonly port: <T>(token: ServiceKeyLike<T>) => T;
}
