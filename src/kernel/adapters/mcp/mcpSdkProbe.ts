/**
 * MCP 官方 SDK 可用性探测（MCP SDK availability probe）。
 *
 * 动机（A1 接线）：`sdkMcpServerAdapter` 是**可选增强路径**——SDK 不可用时必须回落既有手写
 * `src/protocols/mcp/*` 实现，并**如实打印回落原因**（绝不静默降级）。本探测把「可用性 + 不可用原因」
 * 收成一处，供 `mcp serve` 与单测共用。
 *
 * 2026-11-08：v1 单包 `@modelcontextprotocol/sdk` 已拆成 v2 的
 * `@modelcontextprotocol/server` + `@modelcontextprotocol/client`。探测口径按**真实用到的包/子路径**
 * 逐条实载：server 根（`McpServer`）、server `/stdio`（stdio 部署）、client 根（`Client` +
 * `InMemoryTransport` + 传输类）、client `/stdio`（stdio 连接器）。任一缺失即回退并报原因。
 */
import { ErrorMessage } from '../../util/errorMessage.ts';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { KernelTexts } from '../../util/kernelTexts.ts';

/** 服务端包（McpServer / StdioServerTransport）。 */
const SERVER_PACKAGE = '@modelcontextprotocol/server';
/** 客户端包（Client / 传输 / 版本常量）。 */
const CLIENT_PACKAGE = '@modelcontextprotocol/client';

/** 探测所需模块（包名 + 子路径；与适配器/部署形态的真实导入路径逐字一致）。 */
const REQUIRED = [
  SERVER_PACKAGE,
  `${SERVER_PACKAGE}/stdio`,
  CLIENT_PACKAGE,
  `${CLIENT_PACKAGE}/stdio`,
] as const;

/** 单条模块装载结果。 */
export interface McpSdkModuleResult {
  /** 包名或子路径（如 `@modelcontextprotocol/server/stdio`）。 */
  readonly specifier: string;
  /** 是否实载成功。 */
  readonly ok: boolean;
  /** 失败原因；成功时 undefined。 */
  readonly reason?: string | undefined;
}

/** SDK 可用性探测结果。 */
export interface McpSdkProbeResult {
  /** 是否可用（全部必需模块可实载）。 */
  readonly available: boolean;
  /** 解析到的服务端包版本；不可用（未安装）时 undefined。 */
  readonly version?: string | undefined;
  /** SDK 的 `LATEST_PROTOCOL_VERSION`（实际对外服务的协议版本；读不到时 undefined）。 */
  readonly protocolVersion?: string | undefined;
  /** SDK 声明支持的全部协议版本（读不到时 undefined）。 */
  readonly supportedProtocolVersions?: readonly string[] | undefined;
  /** SDK 是否原生支持 2026-07-28（`mcp serve` 据此决定是否走 SDK 路径）。 */
  readonly supports20260728?: boolean | undefined;
  /** 不可用原因（人类可读短句）；可用时为 undefined。 */
  readonly reason?: string | undefined;
  /** 逐模块装载明细（可用时也给出，便于日志核对版本形态）。 */
  readonly modules: readonly McpSdkModuleResult[];
}

/** 协议版本探测结果。 */
interface ProtocolProbe {
  readonly current?: string | undefined;
  readonly supported?: readonly string[] | undefined;
}

/**
 * 官方 MCP SDK 可用性探测器（静态方法族，无实例状态）。
 */
export class McpSdkProbe {
  /**
   * 探测 SDK 是否可加载（逐条实载适配器真正用到的包/子路径）。
   * @returns 可用性 + 版本 + 不可用原因 + 逐模块明细
   */
  public static async check(): Promise<McpSdkProbeResult> {
    const modules = await Promise.all(REQUIRED.map((specifier) => McpSdkProbe.load(specifier)));
    const version = McpSdkProbe.versionOfPackage(SERVER_PACKAGE);
    const protocol = await McpSdkProbe.protocolOf();
    return McpSdkProbe.assemble(modules, version, version !== undefined, protocol);
  }

  /**
   * 读取 SDK 的协议版本声明（动态导入，SDK 缺失时返回空）。
   * @returns 当前版本与支持列表。
   */
  private static async protocolOf(): Promise<ProtocolProbe> {
    try {
      const types = (await import(CLIENT_PACKAGE)) as {
        readonly LATEST_PROTOCOL_VERSION?: unknown;
        readonly SUPPORTED_PROTOCOL_VERSIONS?: unknown;
      };
      return {
        ...(typeof types.LATEST_PROTOCOL_VERSION === 'string'
          ? { current: types.LATEST_PROTOCOL_VERSION }
          : {}),
        ...(Array.isArray(types.SUPPORTED_PROTOCOL_VERSIONS)
          ? {
              supported: types.SUPPORTED_PROTOCOL_VERSIONS.filter(
                (entry): entry is string => typeof entry === 'string',
              ),
            }
          : {}),
      };
    } catch {
      return {};
    }
  }

  /**
   * 汇总逐模块结果。
   * @param modules 逐模块装载结果
   * @param version 包版本（可缺省）
   * @param installed 包声明是否可解析
   * @param protocol SDK 协议版本声明
   * @returns 探测结果（含失败原因汇总）
   */
  private static assemble(
    modules: readonly McpSdkModuleResult[],
    version: string | undefined,
    installed: boolean,
    protocol: ProtocolProbe,
  ): McpSdkProbeResult {
    const failed = modules.filter((entry) => !entry.ok);
    const supported20260728 = protocol.supported?.includes('2026-07-28') === true;
    if (failed.length === 0) {
      return {
        available: true,
        modules,
        ...(version !== undefined ? { version } : {}),
        ...(protocol.current !== undefined ? { protocolVersion: protocol.current } : {}),
        ...(protocol.supported !== undefined
          ? { supportedProtocolVersions: protocol.supported }
          : {}),
        supports20260728: supported20260728,
      };
    }
    const detail = failed
      .map((entry) => KernelTexts.get('mcpSdkProbe.detail.text.1_2', { arg0: String(entry.specifier), arg1: String(entry.reason ?? KernelTexts.get('mcpSdkProbe.detail.text.1')) }))
      .join(KernelTexts.get('common.separator.semicolon'));
    const head = installed
      ? KernelTexts.get('mcpSdkProbe.head.text.1')
      : KernelTexts.get('mcpSdkProbe.head.text.2');
    return {
      available: false,
      reason: KernelTexts.get('mcpSdkProbe.assemble.reason.1', { arg0: String(head), arg1: String(detail) }),
      modules,
      supports20260728: false,
    };
  }

  /**
   * 实载单个包/子路径。
   * @param specifier 包名或子路径
   * @returns 该模块的装载结果
   */
  private static async load(specifier: string): Promise<McpSdkModuleResult> {
    try {
      await import(specifier);
      return { specifier, ok: true };
    } catch (error) {
      return { specifier, ok: false, reason: ErrorMessage.of(error) };
    }
  }

  /**
   * 解析包版本号。
   *
   * 不用 `import.meta.resolve`：源码直跑态下裸说明符解析不稳定；改用 `createRequire` 解析包主入口，
   * 再向上找 `name` 字段等于目标包名的 package.json（按内容判定，不按目录层级猜）。
   * @param packageName 包名
   * @returns 版本号；未安装/不可读时 undefined
   */
  private static versionOfPackage(packageName: string): string | undefined {
    const require = createRequire(import.meta.url);
    let start: string;
    try {
      start = require.resolve(packageName);
    } catch {
      return undefined;
    }
    let dir = dirname(start);
    for (let depth = 0; depth < 8; depth += 1) {
      const candidate = join(dir, 'package.json');
      if (McpSdkProbe.nameOf(candidate) === packageName) {
        return McpSdkProbe.versionOf(candidate);
      }
      const parent = dirname(dir);
      if (parent === dir) return undefined;
      dir = parent;
    }
    return undefined;
  }

  /**
   * 读取某个 package.json 的 `name` 字段。
   * @param packageJsonPath 候选 package.json 路径
   * @returns 包名；文件缺失 / 不可解析 / 无 name 时 undefined
   */
  private static nameOf(packageJsonPath: string): string | undefined {
    if (!existsSync(packageJsonPath)) {
      return undefined;
    }
    try {
      const parsed = JSON.parse(readFileSync(packageJsonPath, 'utf8')) as { name?: unknown };
      return typeof parsed.name === 'string' ? parsed.name : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * 读取包版本号。
   * @param packageJsonPath 包的 package.json 绝对路径
   * @returns 版本号；文件不可读 / 无 version 字段时 undefined
   */
  private static versionOf(packageJsonPath: string): string | undefined {
    try {
      const parsed = JSON.parse(readFileSync(packageJsonPath, 'utf8')) as { version?: unknown };
      return typeof parsed.version === 'string' ? parsed.version : undefined;
    } catch {
      return undefined;
    }
  }
}
