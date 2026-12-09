import { EgressProxy } from './egressProxy.ts';
import type { NetworkEgressOptions } from '../../../contracts/ports/runtime/sandbox/networkEgressOptions.ts';

/**
 * 出口代理生命周期（R2）：启动 → 回填 proxyPort → 随 runtime 关闭。
 *
 * 组合根在 `mode:'proxy'` 时调用 `launch`：拿回填了端口的 options 注入沙箱/环境，
 * `close` 挂进内核 close 链。启动失败（端口占用等）fail-closed 整体失败——
 * 静默降档到 'guard' 会让宿主误以为网络已被隔离。
 */
export class EgressProxyLauncher {
  /** 纯静态类：禁止实例化——没有任何实例构造路径，v8 函数计数恒为未执行。 */
  /* v8 ignore next */
  private constructor() {}

  /**
   * 启动本地代理并回填 options 的 proxyPort。
   * @param options egress 配置（mode 必须 'proxy'；端口字段被回填覆盖）。
   * @returns 代理句柄（stop 后端口失效）与回填后的 options。
   */
  public static async launch(options: NetworkEgressOptions): Promise<{
    readonly proxy: EgressProxy;
    readonly resolved: NetworkEgressOptions;
  }> {
    const proxy = new EgressProxy(options);
    await proxy.start();
    return {
      proxy,
      resolved: { ...options, mode: 'proxy', proxyPort: proxy.port, proxyToken: proxy.token },
    };
  }
}
