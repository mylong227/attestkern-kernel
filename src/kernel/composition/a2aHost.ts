import type { AgentPort } from '../../contracts/ports/runtime/agent/agentPort.ts';
import type { A2aServerOptions } from '../../contracts/ports/a2aServerOptions.ts';
import type { A2aServerDefaults } from '../../contracts/ports/a2aServerDefaults.ts';
import type { HostFacade } from '../../contracts/ports/host/hostFacade.ts';
import { ErrorCode, AttestError } from '../../contracts/errors/attestError.ts';
import { builtinDefaults } from '../util/builtinDefaults.ts';
import { A2aHttpServer } from '../../protocols/a2a/a2aHttpServer.ts';

/** 组合层拥有 A2A 协议服务，将其生命周期绑定到宿主 Agent。 */
export class A2aHost {
  private readonly servers = new Set<A2aHttpServer>();
  private closing: Promise<void> | undefined;

  /** @param agent 所属内核的执行端口。@param host 宿主能力门面（组合根装配）。 */
  public constructor(private readonly agent: AgentPort, private readonly host: HostFacade) {}

  /** @param options 监听与发布选项（defaults 由组合根从数据文件注入）。@returns 已启动且由宿主管理的服务。 */
  public async open(
    options: Omit<A2aServerOptions, 'agent' | 'defaults' | 'hostFacade'> & { defaults?: A2aServerDefaults },
  ): Promise<A2aHttpServer> {
    if (this.closing !== undefined) throw new AttestError(ErrorCode.NOT_READY, 'A2A 宿主已关闭');
    // 组合根读取 defaults/a2a.json（单一真相源）注入；调用方可显式覆盖（测试隔离）。
    const defaults = options.defaults ?? (builtinDefaults.json('a2a') as A2aServerDefaults);
    const server = new A2aHttpServer({ ...options, defaults, agent: this.agent, hostFacade: this.host });
    this.servers.add(server);
    try {
      await server.listen();
      if (this.closing !== undefined) throw new AttestError(ErrorCode.NOT_READY, 'A2A 宿主正在关闭');
      return server;
    } catch (error) {
      this.servers.delete(server);
      await server.close();
      throw error;
    }
  }

  /** 停止全部协议入口并释放监听。 */
  public close(): Promise<void> {
    this.closing ??= Promise.all([...this.servers].map((server) => server.close())).then(() => { this.servers.clear(); });
    return this.closing;
  }
}
