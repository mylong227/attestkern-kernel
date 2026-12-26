import type { AttestConfig } from '../../contracts/ports/config/attestConfig.ts';
import type { LspLimits } from '../../contracts/ports/config/runtimeLimits/lspLimits.ts';
import type { LspPort } from '../../contracts/ports/tool/lsp/lspPort.ts';
import { LspUri } from '../adapters/lsp/install/uri.ts';

/** 每个宿主持有独立的延迟启动端口，超时沿用启动时解析的限制。 */
export class LspInstaller {
  /**
   * 配置了服务器命令时提供 LSP 端口，首次查询时才加载进程适配器。
   * 查询就绪状态、关闭未使用的端口均不会加载进程模块。
   * rootUri 缺省用 workspaceRoot 推导的 file:// URI。
   */
  public assemble(partial: Pick<AttestConfig, 'workspaceRoot' | 'lspServer'>, lspLimits: LspLimits): LspPort | undefined {
    if (partial.lspServer === undefined || partial.lspServer.serverCommand.trim() === '') {
      return undefined;
    }
    const server = {
      serverCommand: partial.lspServer.serverCommand,
      serverArgs: partial.lspServer.serverArgs?.slice(),
      rootUri: partial.lspServer.rootUri ?? LspUri.fileToUri(partial.workspaceRoot),
    };
    const timeouts = {
      requestTimeoutMs: lspLimits.requestTimeoutMs,
      diagnosticsTimeoutMs: lspLimits.diagnosticsTimeoutMs,
    };
    let active: Required<LspPort> | undefined;
    let loading: Promise<Required<LspPort>> | undefined;
    const open = (): Promise<Required<LspPort>> => {
      loading ??= import('../adapters/lsp/install/client.ts').then(({ LspProcessAdapter }) => {
        active = new LspProcessAdapter(server, timeouts);
        return active;
      });
      return loading;
    };
    return {
      name: 'lsp-process',
      get ready() { return active?.ready ?? false; },
      definition: async (...args) => (await open()).definition(...args),
      references: async (...args) => (await open()).references(...args),
      hover: async (...args) => (await open()).hover(...args),
      diagnostics: async (file) => (await open()).diagnostics(file),
      symbols: async (file) => (await open()).symbols(file),
      workspaceSymbols: async (query) => (await open()).workspaceSymbols(query),
      codeActions: async (...args) => (await open()).codeActions(...args),
      shutdown: async () => {
        const current = loading;
        if (current === undefined) return;
        const port = await current;
        if (current !== loading) return;
        loading = undefined;
        active = undefined;
        await port.shutdown();
      },
    };
  }
}
