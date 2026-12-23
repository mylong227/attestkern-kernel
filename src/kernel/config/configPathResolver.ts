import { isAbsolute, resolve } from 'node:path';
import { ConfigError } from './configError.ts';
import { ErrorMessage } from '../../foundation/errorMessage.ts';
import { log } from '../util/api/logging.ts';
import { WorkspaceGuard } from '../util/api/workspace.ts';

/**
 * 配置里「路径型字段」的统一解析器（R4/p07-6）。
 *
 * ## 为什么必须有它
 *
 * 旧实现同一段配置里「缺省」与「显式」用的基准不同：`plugin.dir` 缺省按 `workspaceRoot`
 * 拼（`<ws>/.attestkern/plugins`），一旦显式写值就变成 `resolve(value)`——**进程 cwd 基准**，
 * 且不受 `WorkspaceGuard` 遏制；`capflow.policyPath` 直接 `readFileSync(相对路径)`，同样是
 * cwd 基准。服务以不同 `WorkingDirectory` 启动（systemd / 容器 / 嵌入式宿主）时读到的是
 * 另一份代码或空目录，而相对路径里的 `..` 也没有任何一道闸。
 *
 * ## 口径（单点）
 *
 * 1. **相对路径一律按 `workspaceRoot` 解析**，并做工作区遏制（词法 + 符号链接逃逸）——
 *    相对写法不再有「换 cwd 语义反转」的漂移面；
 * 2. **绝对路径是操作者的显式意图**（运维托管目录，如 `plugin.dir` 指向仓外插件树），
 *    不做重新基准、也不拒绝——但越出工作区时留一条 warn（旧行为是静默接受，越界无任何信号）；
 * 3. `workspaceRoot` 为空（少数直接构造的测试夹具）时基准退回进程 cwd——此时相对基准等于
 *    旧行为，但遏制闸仍然生效。
 */
export class ConfigPathResolver {
  // 纯静态类：私有构造器只为禁止实例化，任何运行路径都不会调用它。
  /* v8 ignore next */
  private constructor() {}

  /**
   * 解析路径型配置字段为绝对路径。
   * @param field 字段名（报错点名，如 `plugin.dir` / `capflow.policyPath`）。
   * @param value 配置原文（相对或绝对）。
   * @param workspaceRoot 工作区根（相对基准 + 遏制边界）。
   * @returns 绝对路径（相对值保证落在工作区内）。
   * @throws ConfigError 相对路径越出工作区 / 经符号链接逃逸 / 路径非法。
   */
  public static resolve(field: string, value: string, workspaceRoot: string): string {
    const trimmed = value.trim();
    const base = workspaceRoot.trim() === '' ? process.cwd() : workspaceRoot;
    if (isAbsolute(trimmed)) {
      const absolute = resolve(trimmed);
      if (!new WorkspaceGuard(base).isInside(absolute)) {
        log.warn('config.path.outside_workspace', {
          field,
          path: absolute,
          workspaceRoot: base,
          note: '绝对路径按显式意图接受（运维托管目录）；相对路径会按工作区根解析并被遏制',
        });
      }
      return absolute;
    }
    try {
      return new WorkspaceGuard(base).resolveSafe(trimmed);
    } catch (error) {
      throw new ConfigError(
        `配置 ${field}=${String(value)} 解析失败：${ErrorMessage.of(error)}` +
          `（相对路径按工作区根 ${base} 解析，且不得越出工作区——越界写法的代码/策略文件不接受配置注入）`,
      );
    }
  }

  /**
   * 可选路径字段的空值透传解析。
   * @param field 字段名。
   * @param value 配置原文（`undefined` 时为「未配置」）。
   * @param workspaceRoot 工作区根。
   * @returns 未配置时为 `undefined`，否则为绝对路径（相对值保证落在工作区内）。
   * @throws ConfigError 相对路径越出工作区 / 经符号链接逃逸 / 路径非法。
   */
  public static resolveOptional(
    field: string,
    value: string | undefined,
    workspaceRoot: string,
  ): string | undefined {
    return value === undefined ? undefined : ConfigPathResolver.resolve(field, value, workspaceRoot);
  }
}
