import { ConfigError } from '../../contracts/errors/configError.ts';
import type { FileConfig } from '../../contracts/ports/config/fileConfig.ts';
import { McpAuthConfigValidator } from './mcpAuthConfigValidator.ts';

/** MCP 服务器名称唯一，传输参数必须与本地或远端连接方式匹配。 */
export class McpServerConfigValidator {
  private static readonly MCP_SERVER_KEYS: ReadonlySet<string> = new Set([
    'name',
    'command',
    'args',
    'env',
    'cwd',
    'url',
    'headers',
    'auth',
  ]);

  /** 校验配置中的服务器列表，按输入顺序报告首个错误。 */
  public static validate(cfg: FileConfig): void {
    const servers: unknown = cfg.mcpServers;
    if (servers === undefined) {
      return;
    }
    if (!Array.isArray(servers)) {
      throw new ConfigError(`mcpServers 应为数组`);
    }
    // 重名会让后一条静默顶替前一条：McpGateway 以 name 为连接键，后者会先 dispose 前者的
    // 连接并注销其全部工具——配置里复制粘贴一个重名条目，第一台服务器的工具面就消失了。
    const seenNames = new Map<string, number>();
    for (const [index, server] of servers.entries()) {
      if (typeof server !== 'object' || server === null) {
        throw new ConfigError(`mcpServers[${String(index)}] 需为对象`);
      }
      const record = server as Record<string, unknown>;
      if (typeof record.name !== 'string') {
        throw new ConfigError(`mcpServers[${String(index)}] 需含字符串 name`);
      }
      const previous = seenNames.get(record.name);
      if (previous !== undefined) {
        throw new ConfigError(
          `mcpServers 名称重复："${record.name}" 同时出现在下标 ${String(previous)} 与 ${String(index)}；` +
            `后一条会顶替前一条的连接与工具（fail-closed，请改成唯一名称）`,
        );
      }
      seenNames.set(record.name, index);
      McpServerConfigValidator.validateFields(record, index);
      McpServerConfigValidator.validateTransport(record, index);
    }
  }

  private static validateFields(record: Record<string, unknown>, index: number): void {
    // M117 文件面补全：条目内未知键 fail-closed（顶层有 KNOWN_KEYS 拦截，条目内此前没有）。
    for (const key of Object.keys(record)) {
      if (!McpServerConfigValidator.MCP_SERVER_KEYS.has(key)) {
        throw new ConfigError(
          `mcpServers[${String(index)}] 含未知键 "${String(key)}"（允许：${[...McpServerConfigValidator.MCP_SERVER_KEYS].join(' / ')}）——拼错的字段会被静默忽略，故 fail-closed`,
        );
      }
    }
    // M117 文件面补全：env / cwd 与运行时 McpServerConfig 同形（连接器早已消费）。
    McpServerConfigValidator.validateStringMap(record.env, `mcpServers[${index}].env`);
    if (record.cwd !== undefined && (typeof record.cwd !== 'string' || record.cwd === '')) {
      throw new ConfigError(`mcpServers[${String(index)}].cwd 必须是非空字符串`);
    }
    // R4/p07-4：`args` 必须是非空元素数组——字符串会被连接器 `[...server.args]` 展开成
    // 逐字符参数（静默错参数），对象/数字则在装配期抛裸 TypeError（错误距离配置文件很远）。
    // 与本文件对 env/cwd/headers 的标准一致：写错就 fail-closed 点名。
    if (record.args !== undefined) {
      if (
        !Array.isArray(record.args) ||
        record.args.some((arg) => typeof arg !== 'string' || arg === '')
      ) {
        throw new ConfigError(
          `mcpServers[${String(index)}].args 必须是字符串数组（每项非空；对象/数字/单个字符串都会被连接器按错参数处理）`,
        );
      }
    }
  }

  private static validateTransport(record: Record<string, unknown>, index: number): void {
    // 二形态 fail-closed：stdio 给 command，远端给 http/https url；二者恰好其一。
    // R4/p07-4：`command: ""` 不再算「有命令」——空串 spawn 只会 ENOENT。
    const hasCommand = typeof record.command === 'string' && record.command.trim() !== '';
    const hasUrl =
      typeof record.url === 'string' && /^https?:\/\//i.test(record.url) && record.url !== '';
    if (hasCommand === hasUrl) {
      throw new ConfigError(
        `mcpServers[${String(index)}]（${String(record.name)}）需二选一：本地进程给字符串 command，` +
          `或远端服务器给 http/https 的 url（不可同时给、不可都不给）`,
      );
    }
    if (hasCommand && (record.headers !== undefined || record.auth !== undefined)) {
      throw new ConfigError(
        `mcpServers[${String(index)}]（${String(record.name)}）的 headers/auth 仅适用于远端 url 形态`,
      );
    }
    // review-r20 P2-5：env/cwd/args 仅适用于 stdio command 形态——url 形态带这些键此前被
    // 静默忽略（正是 M117 自称堵掉的「声明-校验-接线」缺口在同一形态上的残留）。
    if (
      !hasCommand &&
      (record.env !== undefined || record.cwd !== undefined || record.args !== undefined)
    ) {
      throw new ConfigError(
        `mcpServers[${String(index)}]（${String(record.name)}）的 env/cwd 仅适用于本地 command 形态（args 同理）——远端 url 服务器没有子进程，写了也会被静默忽略，故 fail-closed`,
      );
    }
    McpServerConfigValidator.validateStringMap(record.headers, `mcpServers[${index}].headers`);
    if (record.auth !== undefined) {
      const message = McpAuthConfigValidator.validate(record.auth, `mcpServers[${index}].auth`);
      if (message !== undefined) {
        throw new ConfigError(message);
      }
    }
  }

  private static validateStringMap(value: unknown, path: string): void {
    if (value === undefined) return;
    if (typeof value !== 'object' || value === null || Array.isArray(value)
      || Object.values(value as Record<string, unknown>).some(entry => typeof entry !== 'string')) {
      throw new ConfigError(`${path} 必须是字符串键值对象`);
    }
  }
}
