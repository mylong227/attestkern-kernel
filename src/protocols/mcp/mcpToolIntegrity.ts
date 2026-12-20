import { createHash } from 'node:crypto';
import { Canonical } from '../../foundation/canonical.ts';
import type { HostFacade } from '../../contracts/ports/host/hostFacade.ts';
import { ENV } from '../../contracts/ports/config/envName.ts';
import type { McpToolDescriptor } from './mcpProtocol.ts';
import type { McpToolIntegrityResult } from "./mcpToolIntegrity/mcpToolIntegrityResult.ts";
export type { McpToolIntegrityResult } from "./mcpToolIntegrity/mcpToolIntegrityResult.ts";

/**
 * MCP 工具清单完整性固定（防 tool poisoning / rug-pull，2026-10-24）。
 *
 * 背景：MCP 客户端在连接时拉取远端工具描述；恶意/被入侵服务器可以在首次使用后
 * 悄悄改写描述或 schema（同一工具名），让模型按被篡改的说明调用本地能力。
 * 仅靠 `scanToolDescription` 字符串扫描无法发现「先干净、后变脏」的时序攻击。
 *
 * 本类按 server 记录 **name + description + inputSchema** 的规范化 SHA-256：
 * - 首次见到 → 记录并放行；
 * - 后续同一 server 指纹变化 → `ok:false`，调用方必须 fail-closed（不替换工具注册），
 *   直到进程重启或运维显式确认（`ATTESTKERN_MCP_ALLOW_TOOL_CHANGES=1`）；
 * - 只在内存中保存，不落盘（无额外凭据/路径面）；指纹是摘要，不含原始描述。
 *
 * 已知边界：这是**会话内**固定；进程重启后重新学习。要跨重启固定，宿主应把
 * `fingerprintOf` 的结果写入受信存储并在启动时比对（本类不替宿主决定信任根）。
 */
export class McpToolIntegrity {
  /** 每个 server 上次看到的指纹。 */
  private readonly fingerprints = new Map<string, string>();
  /** 每个 server 上次看到的逐工具指纹（用于变化明细）。 */
  private readonly toolHashes = new Map<string, ReadonlyMap<string, string>>();
  /**
   * 每个 server **曾出现过**的工具名 → 最后一次指纹（墓碑）。
   *
   * 2026-12-12 CR5：只按「当前基线」比对可被「先删后加」两步绕过——第一次 list_changed
   * 删掉 X（纯删 ⇒ 放行并重基线为无 X），第二次把 X 连篡改后的描述加回来（相对新基线是
   * 纯增 ⇒ 又放行）。因此删除不抹掉墓碑：同名重加时按墓碑比对，只有**从未见过**的新名字
   * 才算纯增。
   */
  private readonly tombstones = new Map<string, ReadonlyMap<string, string>>();

  /** 宿主能力门面（阶段3步骤3.4-c3-g）：环境（运维确认开关）/ 日志经此注入。 */
  public constructor(private readonly host: HostFacade) {}

  /**
   * 检查并记录一份工具清单。
   * @param server 服务器名。
   * @param tools 工具描述列表。
   * @param allowChanges 显式允许本次变化（运维确认；缺省读 env）。
   * @returns 检查结果。
   */
  public check(
    server: string,
    tools: readonly McpToolDescriptor[],
    allowChanges: boolean = this.host.env.raw(ENV.mcpAllowToolChanges) === '1',
  ): McpToolIntegrityResult {
    const current = McpToolIntegrity.fingerprintOf(tools);
    const previous = this.fingerprints.get(server);
    const currentHashes = McpToolIntegrity.toolHashesOf(tools);
    if (previous === undefined) {
      this.remember(server, current, currentHashes);
      return { ok: true, changed: false, previous: undefined, current, changedTools: [] };
    }
    if (previous === current) {
      this.remember(server, current, currentHashes);
      return { ok: true, changed: false, previous, current, changedTools: [] };
    }
    // remember() 同时写 fingerprints 与 toolHashes，且无删除接口 ⇒ 有 previous 必有逐工具
    // 指纹；`?? new Map()` 仅为类型收口，运行期不可达。
    /* v8 ignore next 1 */
    const before = this.toolHashes.get(server) ?? new Map<string, string>();
    const tombstones = this.tombstones.get(server) ?? new Map<string, string>();
    const changedTools = [...currentHashes.keys(), ...before.keys()].filter(
      (name) => before.get(name) !== currentHashes.get(name),
    );
    const uniqueTools = [...new Set(changedTools)].sort();
    // 纯增删（工具集合变化）是 MCP list_changed 的正常形态：允许并重新基线；
    // 但**同名工具的描述/schema 变化**是 rug-pull 的核心形态，必须拒绝。
    // 「同名」按墓碑判定（曾出现过），否则删掉再加回即绕过（CR5）。
    const modified = uniqueTools.filter((name) => {
      const currentHash = currentHashes.get(name);
      if (currentHash === undefined) return false;
      const baseline = before.get(name) ?? tombstones.get(name);
      return baseline !== undefined && baseline !== currentHash;
    });
    if (modified.length === 0 && uniqueTools.length > 0) {
      this.remember(server, current, currentHashes);
      this.host.log.warn('mcp.tool_integrity.tools_added_or_removed', { server, changedTools: uniqueTools });
      return { ok: true, changed: true, previous, current, changedTools: uniqueTools };
    }
    if (allowChanges) {
      this.remember(server, current, currentHashes);
      this.host.log.warn('mcp.tool_integrity.changed_allowed', {
        server,
        previous,
        current,
        changedTools: uniqueTools,
      });
      return { ok: true, changed: true, previous, current, changedTools: uniqueTools };
    }
    this.host.log.warn('mcp.tool_integrity.changed', {
      server,
      previous,
      current,
      changedTools: uniqueTools,
    });
    return { ok: false, changed: true, previous, current, changedTools: uniqueTools };
  }

  /**
   * 计算工具清单的规范化指纹（排序后逐项 name/description/inputSchema）。
   *
   * 序列化口径（M96）：`Canonical.stableStringify`（对象 key 字典序 + 剔除 undefined）
   * ——此前 `JSON.stringify` 按插入序序列化，服务端重排同一 schema 的键序就会把指纹
   * 「变」，误触 rug-pull 闸（假阳把正常工具掐到进程重启）。键序不敏感后，只有
   * **语义内容**变化才算漂移；工具数组仍保序（顺序即语义，与 Canonical 定律一致）。
   * @param tools 工具描述列表。
   * @returns SHA-256 hex。
   */
  public static fingerprintOf(tools: readonly McpToolDescriptor[]): string {
    const canonical = [...tools]
      .map((tool) => ({
        name: tool.name,
        description: tool.description ?? '',
        inputSchema: tool.inputSchema ?? null,
      }))
      .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
    return McpToolIntegrity.sha256(Canonical.stableStringify(canonical));
  }

  /**
   * 逐工具指纹（用于变化明细）。
   * @param tools 工具描述列表。
   * @returns 工具名 → SHA-256。
   */
  private static toolHashesOf(tools: readonly McpToolDescriptor[]): ReadonlyMap<string, string> {
    const out = new Map<string, string>();
    for (const tool of tools) {
      out.set(
        tool.name,
        McpToolIntegrity.sha256(
          Canonical.stableStringify([tool.name, tool.description ?? '', tool.inputSchema ?? null]),
        ),
      );
    }
    return out;
  }

  /**
   * SHA-256 hex 摘要（本类三处共用一条实现，不散落 createHash 调用）。
   * @param text 待摘要文本。
   * @returns 小写十六进制。
   */
  private static sha256(text: string): string {
    return createHash('sha256').update(text, 'utf8').digest('hex');
  }

  /**
   * 记录指纹与逐工具指纹。
   * @param server 服务器名。
   * @param fingerprint 指纹。
   * @param hashes 逐工具指纹。
   * @returns 无返回值。
   */
  private remember(server: string, fingerprint: string, hashes: ReadonlyMap<string, string>): void {
    this.fingerprints.set(server, fingerprint);
    this.toolHashes.set(server, hashes);
    // 墓碑只增不减：删除的工具保留最后一次指纹，供「同名重加」比对（CR5）。
    const tombstones = new Map(this.tombstones.get(server) ?? []);
    for (const [name, hash] of hashes) tombstones.set(name, hash);
    this.tombstones.set(server, tombstones);
  }
}
