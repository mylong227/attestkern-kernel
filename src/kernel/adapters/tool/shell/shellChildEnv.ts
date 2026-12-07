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
        // 形如 `--require <shim>`：紧邻的 require 旗标会在下方 `next` 判定里成对消费；
        // `--require=<shim>` 由本 test 整段命中。两条路径都不需要再看 `kept` 末位，
        // 因为 shim 紧随 `--require` 时必然已被 `next` 分支消费（结构不可达的旧兜底已删）。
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

  /**
   * R2 proxy 档：在白名单环境之上注入本地出口代理（curl/语言运行时均认
   * `HTTPS_PROXY/HTTP_PROXY`），并清空 `NO_PROXY` 防旁路。白名单键不含代理变量时
   * 注入也安全——这是**追加**而非继承放宽；凭证仍不进子进程（TLS 终止在代理）。
   * @param base `clean()` 产出的白名单环境。
   * @param proxyPort 本地代理端口（<=0 视为未启用，原样返回）。
   * @returns 注入代理变量后的环境副本（不修改入参）。
   */
  public static withEgressProxy(base: NodeJS.ProcessEnv, proxyPort: number): NodeJS.ProcessEnv {
    if (!Number.isInteger(proxyPort) || proxyPort <= 0) return base;
    const address = `http://127.0.0.1:${String(proxyPort)}`;
    return { ...base, HTTPS_PROXY: address, HTTP_PROXY: address, NO_PROXY: '' };
  }
}
