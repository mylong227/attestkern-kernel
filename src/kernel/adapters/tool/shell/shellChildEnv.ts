import type { EgressProxyEndpoint } from '../../../../contracts/ports/runtime/sandbox/egressProxyEndpoint.ts';
import { adapterEnvironment } from '../../../config/api/adapterEnvironment.ts';

/** 按壳层引号切分 NODE_OPTIONS，保留引号以免含空格的路径在子进程里被拆成两个参数。 */
const splitNodeOptions = (raw: string): readonly string[] => {
  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | undefined;
  for (const char of raw) {
    if (quote !== undefined) {
      current += char;
      if (char === quote) quote = undefined;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      current += char;
      continue;
    }
    if (/\s/u.test(char)) {
      if (current !== '') tokens.push(current);
      current = '';
      continue;
    }
    current += char;
  }
  if (current !== '') tokens.push(current);
  return tokens;
};

/**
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
    const rawNodeOptions = adapterEnvironment.current()['NODE_OPTIONS'] ?? '';
    const parts = splitNodeOptions(rawNodeOptions);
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
    return { ...adapterEnvironment.childProcess(), NODE_OPTIONS: kept.join(' ') };
  }

  /** 向获准子进程注入含客户端令牌的代理 URL；上游服务凭据不进入环境。 */
  public static withEgressProxy(base: NodeJS.ProcessEnv, portSource: number | (() => number | EgressProxyEndpoint)): NodeJS.ProcessEnv {
    const endpoint = typeof portSource === 'number' ? portSource : portSource();
    const proxyPort = typeof endpoint === 'number' ? endpoint : endpoint.port;
    if (!Number.isInteger(proxyPort) || proxyPort <= 0) return base;
    const auth = typeof endpoint === 'number' || endpoint.token === '' ? '' : `attestkern:${encodeURIComponent(endpoint.token)}@`;
    const address = `http://${auth}127.0.0.1:${String(proxyPort)}`;
    return { ...base, HTTPS_PROXY: address, HTTP_PROXY: address, NO_PROXY: '', https_proxy: address, http_proxy: address, no_proxy: '' };
  }
}
