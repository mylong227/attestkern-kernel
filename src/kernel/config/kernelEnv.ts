import { AsyncLocalStorage } from 'node:async_hooks';
import type { EnvName } from '../../contracts/ports/config/envName.ts';
import { childProcessEnvironment } from './childProcessEnvironment.ts';
/**
 * 内核环境变量登记表与唯一读取入口。
 *
 * 2026-11-22 架构收敛：此前 `process.env` 直读散落在 40 多个模块（140 处），
 * 变量名是裸字符串、默认值在调用点、测试只能靠改真实进程环境。现在：
 *
 *  - `ENV`：全部 `ATTESTKERN_*` 的**唯一登记表**（键 = 语义名，值 = 进程环境名）；
 *  - `KernelEnv`：唯一允许触碰 `process.env` 的类（`boundary:check` 规则 8 机检）；
 *  - 调用方只写 `KernelEnv.raw(ENV.repoMap)` 这类带类型的读取，变量名拼错 = 编译错。
 *
 * 读取**不缓存**：测试与宿主仍可在运行期改 `process.env`（既有判据依赖这一点）；
 * 启动层通过 `KernelEnv.capture()` 固定环境，适配器只保存自己需要的策略值。
 */
/** 阶段3步骤3.4-c3-b：环境变量名登记表归契约层；旧路径保留兼容 facade，阶段5退役。 */
export { ENV } from '../../contracts/ports/config/envName.ts';
export type { EnvName } from '../../contracts/ports/config/envName.ts';

const environmentContext = new AsyncLocalStorage<NodeJS.ProcessEnv>();

/** 环境快照入口：全仓唯一允许直接读 `process.env` 的类。 */
export class KernelEnv {
  public static withSnapshot<T>(environment: NodeJS.ProcessEnv, execute: () => T): T {
    return environmentContext.run(environment, execute);
  }

  /** 启动边界只取一次环境，嵌套装配沿用同一份只读值。 */
  public static capture(): Readonly<NodeJS.ProcessEnv> {
    const env = KernelEnv.current();
    return Object.isFrozen(env) ? env : Object.freeze({ ...env });
  }

  public static childProcess(environment: Readonly<NodeJS.ProcessEnv> = KernelEnv.current()): NodeJS.ProcessEnv {
    return childProcessEnvironment.project(environment);
  }

  /** 进程环境引用（唯一读取点；不复制，保持运行期可变语义）。 */
  private static readonly SOURCE: NodeJS.ProcessEnv = process.env;

  // 纯静态工具类：私有构造器只为禁止实例化，任何运行路径都不会调用它。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 当前进程环境表（注入用；调用方不得修改它来做配置）。
   * @returns 进程环境对象。
   */
  public static current(): NodeJS.ProcessEnv {
    return environmentContext.getStore() ?? KernelEnv.SOURCE;
  }

  /**
   * 读取原始值。
   * @param name 登记名。
   * @returns 未设置时为 undefined。
   */
  public static raw(name: EnvName): string | undefined {
    return KernelEnv.current()[name];
  }

  /**
   * 读取去掉首尾空白后的文本；空串/未设置回落默认值。
   * @param name 登记名。
   * @param fallback 默认值。
   * @returns 生效文本。
   */
  public static text(name: EnvName, fallback = ''): string {
    const raw = KernelEnv.raw(name);
    if (raw === undefined || raw.trim() === '') return fallback;
    return raw.trim();
  }

  /**
   * 读取整数；未设置/非整数/低于 `min` 回落默认值（不抛错，调用方可见默认值）。
   * @param name 登记名。
   * @param fallback 默认值。
   * @param min 允许的最小值（含）。
   * @returns 生效整数。
   */
  public static int(name: EnvName, fallback: number, min = 1): number {
    const raw = KernelEnv.raw(name);
    if (raw === undefined || raw.trim() === '') return fallback;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || !Number.isInteger(parsed) || parsed < min) return fallback;
    return parsed;
  }

  /**
   * 读取布尔：`1` / `true` / `yes` / `on` 为真，`0` / `false` / `no` / `off` 为假；
   * 其他值回落默认值。
   * @param name 登记名。
   * @param fallback 默认值。
   * @returns 生效布尔。
   */
  public static bool(name: EnvName, fallback: boolean): boolean {
    const raw = KernelEnv.raw(name)?.trim().toLowerCase();
    if (raw === undefined || raw === '') return fallback;
    if (['1', 'true', 'yes', 'on'].includes(raw)) return true;
    if (['0', 'false', 'no', 'off'].includes(raw)) return false;
    return fallback;
  }
}

/** 适配器沿用当前异步上下文。建立和切换环境快照只属于启动层。 */
export const adapterEnvironment = Object.freeze({
  current: KernelEnv.current,
  raw: KernelEnv.raw,
  /** 仅查询调用方显式传入的策略，未绑定时不回读进程环境。 */
  scopedValue: (name: EnvName) => environmentContext.getStore()?.[name],
  childProcess: KernelEnv.childProcess,
});
