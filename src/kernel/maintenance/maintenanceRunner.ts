/**
 * 维护巡检编排器（2026-10-26，「彻底解决磁盘爆炸」的自动面收口）。
 *
 * ## 为什么需要编排器（各自为政的失败模式）
 *
 * 仓里其实早有 `TmpSweep`（2026-10-22 写的临时目录清扫器）——但它**没有任何生产调用方**，
 * 是一段永远不跑的死代码；`ServeInstance.sweep` 只在"新 serve 起同一端口"时被调，而临时端口
 * 几乎不会被重启；会话存档则连保留策略都没有。结果就是 2026-10-26 实测的 Temp 19 GB
 * （`attestkern-cdp-*` ×1000 = 9.2 GB + `attestkern-crash-*` ×114 = 1.1 GB，两个前缀还都不在清扫名单里）。
 * 编排器把四件事拧成一个入口，serve 启动 / 周期定时 / `gc` 子命令三方共用，各扫各的账：
 *
 * 1. **临时目录清扫**（`TmpSweep`，只认本仓前缀 + 超龄）：扫**两个根**——归属根下的 `tmp/`
 *    （新归属，`AttestHome.tmpRoot()`）与 OS Temp（历史孤儿兜底）；
 * 2. **陈旧 serve 实例记录**（`ServeInstance.sweepAll`，判活失败即删）；
 * 3. **会话保留策略**（`SessionGc`：keepNewest / 年龄 / 总量封顶 + 孤儿附件）；
 * 4. **会话目录半截临时文件**（`archives.sweepTempFiles`，跨分区搬运中断残留）。
 *
 * ## 全部 best-effort（维护永远不能变成新的故障源）
 *
 * 每个子步骤独立 try/catch 进报告，任何一步失败都不抛——serve 启动路径调它，
 * 维护失败绝不能挡住服务起来。
 *
 * ## 旋钮（环境变量，`ATTESTKERN_MAINTENANCE=off` 一键全关）
 *
 * - `ATTESTKERN_MAINTENANCE=off|0|false`：整体停用；
 * - `ATTESTKERN_GC_KEEP` / `ATTESTKERN_GC_MAX_AGE_DAYS` / `ATTESTKERN_GC_MAX_BYTES`：会话保留策略三参数；
 * - `ATTESTKERN_MAINTENANCE_INTERVAL_HOURS`：serve 周期巡检间隔（缺省 6 小时）。
 */
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MaintenanceLimits } from '../../contracts/ports/config/runtimeLimits/maintenanceLimits.ts';
import { ENV } from '../../contracts/ports/config/envName.ts';
import { adapterEnvironment } from '../config/api/adapterEnvironment.ts';
import { AttestHome } from '../util/api/home.ts';
import { runtimeLimits } from '../util/api/limits.ts';
import { SessionArchiveLayout } from '../adapters/storage/api/archive.ts';
import type { MaintenanceOptions } from "./maintenanceRunner/maintenanceOptions.ts";
import type { ServeInstanceRecord } from './serveInstance/serveInstanceRecord.ts';
import { serveInstanceRegistry } from './serveInstanceRegistry.ts';
import { SessionGc, type SessionGcOptions, type SessionGcReport } from './sessionGc.ts';
import { SessionStorageLocation } from './sessionStorageLocation.ts';
import { TmpSweep, type TmpSweepReport } from './tmpSweep.ts';

/** 一天的毫秒数（数据里按"天"表达保留年龄，运行时按毫秒计算）。 */
const DAY_MS = 24 * 60 * 60 * 1000;
export type { MaintenanceOptions } from "./maintenanceRunner/maintenanceOptions.ts";
export type { MaintenanceReport } from "./maintenanceRunner/maintenanceReport.ts";

import type { MaintenanceReport } from "./maintenanceRunner/maintenanceReport.ts";

const archives = new SessionArchiveLayout();

/** 维护巡检编排器（无状态；serve 启动 / 周期 / CLI `gc` 共用同一实现）。 */
export class MaintenanceRunner {
  /** 周期巡检缺省间隔（`defaults/limits.json` 的 `maintenance.intervalHours`，出厂 6 小时）。 */
  public static readonly DEFAULT_INTERVAL_HOURS =
    runtimeLimits.defaults().maintenance.intervalHours;

  /**
   * 从环境变量解析会话 GC 三参数（未设时回落调用方给定值）。
   * @param env 环境变量源。
   * @param base 缺省值。
   * @returns 解析后的三参数（非法值忽略、回落缺省——旋钮写错不能让维护停摆）。
   */
  public static gcParamsFromEnv(
    env: NodeJS.ProcessEnv,
    base: { keepNewest: number; maxAgeMs: number; maxBytes: number },
  ): { keepNewest: number; maxAgeMs: number; maxBytes: number } {
    const out = { ...base };
    const keep = env[ENV.gcKeep];
    if (keep !== undefined && Number.isFinite(Number(keep)) && Number(keep) >= 0) {
      out.keepNewest = Math.floor(Number(keep));
    }
    const ageDays = env[ENV.gcMaxAgeDays];
    if (ageDays !== undefined && Number.isFinite(Number(ageDays)) && Number(ageDays) > 0) {
      out.maxAgeMs = Number(ageDays) * 24 * 60 * 60 * 1000;
    }
    const maxBytes = env[ENV.gcMaxBytes];
    if (maxBytes !== undefined && Number.isFinite(Number(maxBytes)) && Number(maxBytes) > 0) {
      out.maxBytes = Number(maxBytes);
    }
    return out;
  }

  /**
   * 执行一轮巡检（全 best-effort，绝不抛）。
   * @param options 巡检选项。
   * @returns 报告。
   */
  public static run(options: MaintenanceOptions = {}): MaintenanceReport {
    const env = options.env ?? adapterEnvironment.current();
    const disabled = /^(off|0|false)$/i.test((env[ENV.maintenance] ?? '').trim());
    const empty: MaintenanceReport = {
      enabled: false,
      dryRun: options.dryRun === true,
      reason: 'ATTESTKERN_MAINTENANCE=off',
      tmp: [],
      pidSwept: [],
      sessions: null,
      sessionTempFiles: 0,
    };
    if (disabled) return empty;

    const now = options.now ?? Date.now();
    // 显式 home 是可复现/隔离边界：只扫该 home 下的临时根，不把宿主 OS Temp
    // 整目录卷进每轮巡检（Windows CI 上 Temp 条目上万，并跑时会拖死超时判据）。
    // 生产未注入 home 时仍补扫 OS Temp，回收旧版本遗留孤儿。
    const tmpRoots = options.tmpRoots ??
      (options.home !== undefined
        ? [AttestHome.tmpRoot(options.home, env)]
        : [AttestHome.tmpRoot(undefined, env), tmpdir()]);
    // 显式注入 home（判据）走注入路径；生产路径走 SessionStorageLocation（它还认 ATTESTKERN_SESSIONS_DIR）。
    const sessionsDir =
      options.sessionsDir ??
      (options.home !== undefined
        ? join(AttestHome.dir(options.home, env), 'sessions')
        : SessionStorageLocation.defaultDir());
    // 保留策略的层级与生效值见 {@link MaintenanceRunner.resolveGcParams}（抽出去是为了让 run 守住 80 行红线）。
    const gcParams = MaintenanceRunner.resolveGcParams(options, env);

    // 每步独立兜错：维护失败绝不外抛（serve 启动路径在调）。
    const tmp = MaintenanceRunner.sweepTmp(tmpRoots, options, now, gcParams.tmpOlderThanMs);

    let pidSwept: ServeInstanceRecord[] = [];
    try {
      pidSwept = [
        ...serveInstanceRegistry.sweepAll(options.home, options.aliveFn, options.dryRun === true),
      ];
    } catch {
      /* 判活环境异常时跳过本轮 */
    }

    let sessions: SessionGcReport | null = null;
    const gcOptions: SessionGcOptions = {
      sessionsDir,
      keepNewest: gcParams.keepNewest,
      maxAgeMs: gcParams.maxAgeMs,
      maxBytes: gcParams.maxBytes,
      dryRun: options.dryRun,
      now,
    };
    try {
      sessions = SessionGc.run(gcOptions);
      // 集成兜底：SessionGc.run 内部已逐步 try/catch，只有「目录在扫描中被拔盘」这类
      // 环境级异常才会逃逸到这里；维护是 best-effort，跳过本轮而不是挡住 serve 启动。
    } catch {
      /* 会话目录不可读等：跳过本轮 */
    }

    let sessionTempFiles = 0;
    try {
      sessionTempFiles =
        options.dryRun === true ? 0 : archives.sweepTempFiles(sessionsDir);
      // 集成兜底：sweepTempFiles 逐文件 try/catch；逃逸的只可能是环境级异常，下轮再清。
    } catch {
      /* 半截临时文件下轮再清 */
    }

    return {
      enabled: true,
      dryRun: options.dryRun === true,
      tmp,
      pidSwept,
      sessions,
      sessionTempFiles,
    };
  }

  /**
   * 解析保留策略的生效值（层级：显式选项 > 配置段 > env > 数据默认值）。
   *
   * 为什么抽成方法：`run` 已贴着 80 行函数体红线，三层覆盖的条件表达式留在里面会直接越线。
   * env 仍走 `gcParamsFromEnv`（写错忽略、回落默认——维护不许因一个坏环境变量停摆）；
   * `limits.maintenance` 则由配置加载层严格校验过。
   * @param options 巡检选项（读显式覆盖项与 `limits`）。
   * @param env 环境变量表。
   * @returns 生效的四项策略值（年龄统一为毫秒）。
   */
  private static resolveGcParams(
    options: MaintenanceOptions,
    env: NodeJS.ProcessEnv,
  ): { keepNewest: number; maxAgeMs: number; maxBytes: number; tmpOlderThanMs: number } {
    const dataLimits = runtimeLimits.defaults().maintenance;
    const fromEnv = MaintenanceRunner.gcParamsFromEnv(env, {
      keepNewest: dataLimits.keepNewest,
      maxAgeMs: dataLimits.maxAgeDays * DAY_MS,
      maxBytes: dataLimits.maxBytes,
    });
    const configLimits = options.limits;
    return {
      keepNewest: options.keepNewest ?? configLimits?.keepNewest ?? fromEnv.keepNewest,
      maxAgeMs:
        options.sessionMaxAgeMs ??
        (configLimits?.maxAgeDays !== undefined
          ? configLimits.maxAgeDays * DAY_MS
          : fromEnv.maxAgeMs),
      maxBytes: options.sessionMaxBytes ?? configLimits?.maxBytes ?? fromEnv.maxBytes,
      tmpOlderThanMs:
        options.olderThanMs ?? configLimits?.tmpOlderThanMs ?? dataLimits.tmpOlderThanMs,
    };
  }

  /**
   * 逐个临时根清扫（单根失败不挡其余根）。
   * @param roots 临时根。
   * @param options 巡检选项。
   * @param now 当前时刻。
   * @param olderThanMs 生效的年龄阈值（已按「选项 > 配置 > 数据默认」解析）。
   * @returns 各根报告。
   */
  private static sweepTmp(
    roots: readonly string[],
    options: MaintenanceOptions,
    now: number,
    olderThanMs: number,
  ): TmpSweepReport[] {
    const reports: TmpSweepReport[] = [];
    for (const root of roots) {
      try {
        reports.push(
          TmpSweep.run({
            tmpDir: root,
            olderThanMs,
            dryRun: options.dryRun,
            now,
          }),
        );
        // 集成兜底：TmpSweep.run 自己吞掉逐条 IO 失败；单根不可扫描也只可能由
        // 环境级异常触发。单根失败不挡其余根。
      } catch {
        /* 单根失败不挡其余根 */
      }
    }
    return reports;
  }

  /**
   * 把报告压成一行人话（进 serve 启动日志 / `gc` 命令输出）。
   * @param report 巡检报告。
   * @returns 一行摘要。
   */
  public static summarize(report: MaintenanceReport): string {
    if (!report.enabled) {
      return `维护巡检已停用（${report.reason ?? ''}）`;
    }
    const { tmpRemoved, attachments } = MaintenanceRunner.removals(report);
    const parts = [
      `临时条目 ${String(tmpRemoved)}`,
      `陈旧实例记录 ${String(report.pidSwept.length)}`,
    ];
    if (report.sessions !== null) {
      // 删除清单是文件级（.jsonl + sidecar），会话组按「去后缀的基路径」去重计数。
      const groupCount = new Set(
        report.sessions.deletedGroups.map((file) => {
          const norm = file.replace(/\\/g, '/');
          return norm.endsWith('.jsonl.summary.json')
            ? norm.slice(0, -'.jsonl.summary.json'.length)
            : norm.slice(0, -'.jsonl'.length);
        }),
      ).size;
      parts.push(
        `会话组 ${String(groupCount)}`,
        `孤儿附件 ${String(attachments)}`,
      );
    }
    return `维护巡检：${parts.join('，')}，释放 ${MaintenanceRunner.formatBytes(report.sessions?.freedBytes ?? 0)}（不含临时条目）`;
  }

  /** 单项巡检可能失败，统计成功清理的部分时保留其他项目的结果。 */
  private static removals(report: MaintenanceReport) {
    const tmpRemoved = report.tmp.reduce((sum, entry) => sum + entry.removed, 0);
    const attachments = report.sessions?.deletedAttachments.length ?? 0;
    const groups = report.sessions?.deletedGroups.length ?? 0;
    return { tmpRemoved, attachments, total: tmpRemoved + report.pidSwept.length + groups + attachments };
  }

  /**
   * serve 启动入口：跑一轮巡检 + 挂周期定时器。
   *
   * 「真清了东西才打印一行」（避免每次启动刷屏）；全 best-effort——巡检失败绝不挡 serve 起来。
   * @param stderr 进程 stderr（判据注入用；缺省 `process.stderr`）。
   * @param limits `limits.maintenance`（2026-10-30 数据化；缺省 = env + 数据默认值）。
   * @param overrides 判据注入缝（R26 收编时补，serve 生产路径零变化）：
   *   `env` 环境变量源（`ATTESTKERN_MAINTENANCE` 停用旋钮 / 周期间隔），`home` 归属根重定向
   *   （tmp 根 / pid 记录目录 / 会话目录一并重定向 ⇒ 判据 hermetic）。缺省 = process.env。
   * @returns 无返回值。
   */
  public static startup(
    stderr: { write: (chunk: string) => void } = process.stderr,
    limits?: Partial<MaintenanceLimits>,
    overrides?: { readonly env?: NodeJS.ProcessEnv; readonly home?: string },
  ): void {
    const runOptions: MaintenanceOptions = {
      ...(limits !== undefined ? { limits } : {}),
      ...(overrides?.env !== undefined ? { env: overrides.env } : {}),
      ...(overrides?.home !== undefined ? { home: overrides.home } : {}),
    };
    const maintenance = MaintenanceRunner.run(runOptions);
    if (!maintenance.enabled) return;
    const removed = MaintenanceRunner.removals(maintenance).total;
    if (removed > 0) {
      stderr.write(`[attestkern] ${MaintenanceRunner.summarize(maintenance)}\n`);
    }
    MaintenanceRunner.schedule(
      () => MaintenanceRunner.run(runOptions),
      overrides?.env ?? adapterEnvironment.current(),
      limits?.intervalHours,
    );
  }

  /**
   * 周期巡检定时器（serve 常驻期间用；`unref` 不挡进程退出）。
   * @param run 每轮执行体（通常 `() => MaintenanceRunner.run()`）。
   * @param env 环境变量源（`ATTESTKERN_MAINTENANCE_INTERVAL_HOURS` 覆盖；测试注入）。
   * @param intervalHours 配置段覆盖的间隔（`limits.maintenance.intervalHours`；高于 env）。
   * @returns 定时器句柄（serve 退出如需停止可 clearInterval）。
   */
  public static schedule(
    run: () => MaintenanceReport,
    env: NodeJS.ProcessEnv = adapterEnvironment.current(),
    intervalHours?: number,
  ): NodeJS.Timeout {
    const fromEnv = Number(env[ENV.maintenanceIntervalHours]);
    const fallback =
      Number.isFinite(fromEnv) && fromEnv > 0 ? fromEnv : MaintenanceRunner.DEFAULT_INTERVAL_HOURS;
    const interval = intervalHours ?? fallback;
    const timer = setInterval(run, interval * 60 * 60 * 1000);
    timer.unref?.();
    return timer;
  }

  /**
   * 字节数的人话格式（KB/MB/GB 自适应，一位小数）。
   * @param bytes 字节数。
   * @returns 形如 `13.4 MB`。
   */
  public static formatBytes(bytes: number): string {
    if (bytes < 1024) return `${String(bytes)} B`;
    const units = ['KB', 'MB', 'GB', 'TB'];
    let value = bytes;
    let unit = 'B';
    for (const next of units) {
      if (value < 1024) break;
      value /= 1024;
      unit = next;
    }
    return `${value.toFixed(1)} ${unit}`;
  }
}
