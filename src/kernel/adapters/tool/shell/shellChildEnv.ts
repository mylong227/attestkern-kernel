import { KernelEnv } from '../../../config/kernelEnv.ts';/**
 * 子进程环境构造：白名单继承系统变量，并清理宿主注入的 `NODE_OPTIONS` 代理 shim。
 * ShellTool 与交互式 Shell 共用同一口径，避免两条执行路径的行为漂移。
 */
export class ShellChildEnv {
  /** 需要从 `NODE_OPTIONS` 中剔除的代理 shim 模块（命中即丢）。 */
  private static readonly PROXY_SHIM = /node-language-shim\.cjs|node-safe-delete|node-brokered-fs/i;

  /**
   * 构造清理后的环境变量副本。
   * @returns 清理后的 `process.env` 副本（不修改进程环境）
   */
  public static clean(): NodeJS.ProcessEnv {
    const rawNodeOptions = KernelEnv.current()['NODE_OPTIONS'] ?? '';
    const parts = rawNodeOptions.split(/\s+/).filter((opt) => opt !== '');
    const kept: string[] = [];
    for (let index = 0; index < parts.length; index += 1) {
      const opt = parts[index]!;
      if (ShellChildEnv.PROXY_SHIM.test(opt)) {
        // 形如 `--require <shim>`：模块被丢后 `--require` 会变成悬空旗标（Node 直接报错），
        // 故连同紧邻的 require 旗标一起丢。`--require=<shim>` 由上面的 test 整段命中。
        if (kept.at(-1) === '--require' || kept.at(-1) === '-r') kept.pop();
        continue;
      }
      const next = parts[index + 1];
      if (
        (opt === '--require' || opt === '-r') &&
        next !== undefined &&
        ShellChildEnv.PROXY_SHIM.test(next)
      ) {
        index += 1;
        continue;
      }
      kept.push(opt);
    }
    // 白名单继承：只带子进程真正需要的系统变量（PATH/TEMP/…，见
    // defaults/child-process-environment.json）。宿主密钥（API key / token）默认不进
    // 子进程——`shell{command:"env"}` 曾能把整份 process.env 打印进工具输出与事件链。
    return { ...KernelEnv.childProcess(), NODE_OPTIONS: kept.join(' ') };
  }
}
