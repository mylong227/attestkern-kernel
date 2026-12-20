import type { EnvName } from '../config/envName.ts';

/**
 * 宿主环境读取能力端口（阶段3步骤3.4-c3-f）。
 *
 * 协议层读取启动期环境快照（令牌文件覆盖、监听地址、子进程环境等），不得直连 kernel 的
 * `KernelEnv`（env 单入口）。本端口由组合根装配，缺省委托到冻结的 env 快照，协议层只认此契约。
 */
export interface HostEnv {
  /** 当前环境快照（只读）。 */
  current(): NodeJS.ProcessEnv;
  /** 原始字符串值。 */
  raw(name: EnvName): string | undefined;
  /** 字符串值（缺省空串）。 */
  text(name: EnvName, fallback?: string): string;
  /** 整数值（缺省 fallback，下界 min）。 */
  int(name: EnvName, fallback: number, min?: number): number;
  /** 布尔值。 */
  bool(name: EnvName, fallback: boolean): boolean;
  /** 子进程环境（剔除宿主 API key/token 后）。 */
  childProcess(): NodeJS.ProcessEnv;
  /**
   * 在给定环境快照下执行回调（阶段4-d-5）。
   *
   * 跨请求 env 隔离的 AsyncLocalStorage 作用域由组合根侧实现持有；core 经本端口
   * 建立/切换快照，不再直接引用 `KernelEnv.withSnapshot`（env 单入口实现细节）。
   */
  withSnapshot<T>(environment: NodeJS.ProcessEnv, execute: () => T): T;
}
