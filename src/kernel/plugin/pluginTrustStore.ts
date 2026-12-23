import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { AttestHome } from '../util/api/home.ts';
import { ErrorMessage } from '../../foundation/errorMessage.ts';
import { Shape } from '../../foundation/shape/shape.ts';
import { TextBom } from '../../foundation/textBom.ts';
import type { PluginDescriptor } from './manifest/pluginDescriptor.ts';
import type { PluginTrustDecision } from "./pluginTrustStore/pluginTrustDecision.ts";
import type { PluginTrustEntry } from "./pluginTrustStore/pluginTrustEntry.ts";
import type { PluginTrustFile } from "./pluginTrustStore/pluginTrustFile.ts";
import type { TrustLoadResult } from "./pluginTrustStore/trustLoadResult.ts";

/**
 * 宿主侧插件信任记录（用户级 `<AttestHome>/plugin-trust.json`，原子写 0600）。
 *
 * ## 为什么必须有它（R4/p02-2）
 *
 * 装载隔离档此前只看 `pluginsDir/<name>/attestkern.plugin.json` 的 `source` 自述，而该目录
 * 缺省是 `<workspaceRoot>/.attestkern/plugins`——**模型一次 write_file 就能把 remote 翻成
 * local**，从而把「工作区写文件」升级成「宿主进程内执行任意代码」（绕过 Worker 与 OS 沙箱）。
 * 安装期由 `PluginRegistry.install` 写进本记录的是**安装器判定**的来源与清单摘要；装载期
 * 只信「记录存在 且 磁盘清单摘要与记录一致」的来源。
 *
 * ## 诚实边界
 *
 * 与 `WorkspaceTrustStore` 同型：这不是「防篡改」存储——能改用户级文件的人已拥有该用户
 * 权限。它防的是「工作区内可写清单自述换档」这一具体提权路径。记录缺失/损坏/摘要不符
 * **一律按不可信处理并留日志**（不静默、也不拒绝加载——拒绝会把本地开发插件一并打死）。
 */
export class PluginTrustStore {
  /** 记录文件名（用户级）。 */
  public static readonly FILE_NAME = 'plugin-trust.json';
  /** 记录格式版本。 */
  private static readonly VERSION = 1;
  /** 单条记录的形状守卫（形状策略即数据；坏文件整份按不可信处理）。 */
  private static readonly ENTRY_SHAPE = Shape.objectOf({
    source: Shape.literal('bundled', 'local', 'remote'),
    manifestDigest: Shape.matching(/^[0-9a-f]{64}$/u),
    installedAt: Shape.isString,
  });

  /** 记录文件绝对路径。 */
  public readonly path: string;

  /**
   * @param home 用户家目录（**测试隔离注入**；缺省走归属根裁决，见 `AttestHome`）。
   */
  public constructor(home?: string) {
    this.path = join(AttestHome.dir(home), PluginTrustStore.FILE_NAME);
  }

  /**
   * 清单正文摘要（安装与装载两侧同一实现，避免两份口径漂移）。
   * @param manifestText 清单文件原文。
   * @returns SHA-256 十六进制。
   */
  public static digestOf(manifestText: string): string {
    return createHash('sha256').update(manifestText, 'utf8').digest('hex');
  }

  /**
   * 判定某个已安装插件是否仍与安装时的记录一致。
   * @param name 安装目录名（插件身份，取目录名而非清单自述 name，避免被自述值误导）。
   * @param manifestText 磁盘清单原文（缺省空串：读不到即不可能匹配）。
   * @returns 判定结果（不可信时带机读原因码与人读明细）。
   */
  public decide(name: string, manifestText: string): PluginTrustDecision {
    const loaded = this.load();
    if (loaded.problem !== undefined) {
      return { trusted: false, code: loaded.problem, detail: loaded.detail };
    }
    const entry = loaded.entries[name];
    if (entry === undefined) {
      return {
        trusted: false,
        code: 'record-missing',
        detail: `${this.path} 中没有 "${name}" 的安装记录`,
      };
    }
    const digest = PluginTrustStore.digestOf(manifestText);
    if (entry.manifestDigest !== digest) {
      return {
        trusted: false,
        code: 'digest-mismatch',
        detail:
          `磁盘清单摘要与安装时不一致（磁盘 ${digest.slice(0, 12)}… / ` +
          `记录 ${entry.manifestDigest.slice(0, 12)}…）：清单内容在安装后被改写`,
      };
    }
    return { trusted: true, source: entry.source };
  }

  /**
   * 写入/更新一条安装记录（原子写 0600）。
   *
   * 失败**不抛**：安装已完成，记录写不进去只影响「下次装载按不可信处理」——返回告警由调用方
   * 落日志，避免把「记录不可写」报成「插件安装失败」（半安装更难恢复）。
   * @param name 安装目录名。
   * @param source 安装器判定的来源。
   * @param manifestText 写盘的清单原文。
   * @param now 安装时间（测试注入受控时钟）。
   * @returns 写入是否成功 + 告警。
   */
  public record(
    name: string,
    source: PluginDescriptor['source'],
    manifestText: string,
    now: Date = new Date(),
  ): { readonly ok: boolean; readonly warnings: readonly string[] } {
    const loaded = this.load();
    const entries: Record<string, PluginTrustEntry> = { ...loaded.entries };
    entries[name] = {
      source,
      manifestDigest: PluginTrustStore.digestOf(manifestText),
      installedAt: now.toISOString(),
    };
    const rebuilt =
      loaded.problem === undefined
        ? []
        : [`旧记录不可用（${loaded.problem}），已由本次安装重建：${String(loaded.detail)}`];
    try {
      this.write(entries);
      return { ok: true, warnings: rebuilt };
    } catch (error) {
      return {
        ok: false,
        warnings: [
          ...rebuilt,
          `信任记录写入失败（该插件下次装载将按不可信处理）：${ErrorMessage.of(error)}`,
        ],
      };
    }
  }

  /**
   * 读取记录表；缺文件 = 空表（全部不可信），损坏 = 空表 + 原因码。
   * @returns 记录表与问题码。
   */
  private load(): TrustLoadResult {
    if (!existsSync(this.path)) {
      return { entries: {} };
    }
    let raw: string;
    try {
      raw = readFileSync(this.path, 'utf8');
    } catch (error) {
      return {
        entries: {},
        problem: 'record-corrupt',
        detail: `记录不可读：${ErrorMessage.of(error)}`,
      };
    }
    try {
      const parsed: unknown = JSON.parse(TextBom.strip(raw));
      if (!Shape.isObject(parsed)) {
        return { entries: {}, problem: 'record-corrupt', detail: '记录顶层不是对象' };
      }
      if (parsed['version'] !== PluginTrustStore.VERSION) {
        return {
          entries: {},
          problem: 'record-unknown-version',
          detail: `version=${String(parsed['version'])}（本宿主支持 ${String(PluginTrustStore.VERSION)}）`,
        };
      }
      const plugins = parsed['plugins'];
      if (!Shape.recordOf(PluginTrustStore.ENTRY_SHAPE)(plugins)) {
        return { entries: {}, problem: 'record-corrupt', detail: '记录条目形状非法' };
      }
      return { entries: plugins };
    } catch (error) {
      return {
        entries: {},
        problem: 'record-corrupt',
        detail: `记录非 JSON：${ErrorMessage.of(error)}`,
      };
    }
  }

  /**
   * 原子写入记录（临时文件 + rename；0600）。
   * @param entries 记录表。
   * @returns 无返回值（失败抛错，由 `record` 归一为告警）。
   */
  private write(entries: Readonly<Record<string, PluginTrustEntry>>): void {
    const dir = dirname(this.path);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }
    const payload: PluginTrustFile = { version: PluginTrustStore.VERSION, plugins: entries };
    const tmp = `${this.path}.tmp-${String(process.pid)}-${String(Date.now())}`;
    try {
      writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      });
      renameSync(tmp, this.path);
    } catch (error) {
      // 临时文件可能残留；尽力清掉，清理失败不掩盖原始错误。
      try {
        rmSync(tmp, { force: true });
      } catch {
        // 竞态下另一进程可能已清掉；忽略。
      }
      throw error;
    }
  }
}
