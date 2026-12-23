import { AttestError, ErrorCode } from '../../../contracts/errors/attestError.ts';
import type { ToolDefinition } from '../../../contracts/ports/tool/tool/toolDefinition.ts';
import type { ToolPort } from '../../../contracts/ports/tool/tool/toolPort.ts';
import type { ToolHandler } from '../../../contracts/ports/tool/toolHandler.ts';
import type { ToolRegistryPort } from '../../../contracts/ports/tool/toolRegistryPort.ts';
import type { RegistryToolPort } from './registryToolPort.ts';
import type { ToolPackage } from './toolPackage.ts';

/** 将工具包的读写两面分开。按包顺序从内向外装饰，再把最终执行端口交给每个安装器。 */
export class ToolPackageInstaller {
  public constructor(private readonly registry: RegistryToolPort) {}

  public install(packages: readonly ToolPackage[]): ToolPort {
    const ids = new Set<string>();
    for (const pkg of packages) {
      if (ids.has(pkg.id)) throw new AttestError(ErrorCode.ALREADY_EXISTS, `工具包重复注册: ${pkg.id}`);
      ids.add(pkg.id);
    }
    let port: ToolPort = this.registry;
    for (const pkg of packages) {
      if (pkg.decorate !== undefined) port = pkg.decorate(port);
    }
    for (const pkg of packages) pkg.install(this.registry, port);
    return port;
  }

  /** 保留工具实例的 this 绑定。内置重名沿用注册表的拒绝语义。 */
  public static register(
    registry: ToolRegistryPort,
    ...tools: readonly { readonly definition: ToolDefinition; readonly handle: ToolHandler }[]
  ): void {
    for (const tool of tools) {
      registry.register(tool.definition, (call, context) => tool.handle(call, context));
    }
  }
}
