/**
 * 长时程任务的结构化状态件（2026-10-24，P0-2 / P1-2）。
 *
 * 解决的问题：长任务跨 context window 时，模型唯一能记住的只有「上下文里还在的东西」。
 * `ContextCompactor` 摘要能缓解，但摘要**不是状态**：它不知道「哪几条功能已经真的做完」，
 * 也无法阻止模型「过早宣布完成」或「重复做已经做完的部分」。
 *
 * 这里管理的是**磁盘上的三件套**（Anthropic 长时程 harness 的同一取向）：
 *  - `.attestkern/tasks/<slug>/features.json`：功能清单，每项带 `passes` 布尔（机械可勾选）；
 *  - `.attestkern/tasks/<slug>/progress.md`：append-only 进度（回合末写，不写回上下文）；
 *  - `.attestkern/tasks/<slug>/init.sh`（Windows 另有 `init.cmd`）：启动/验证入口。
 *
 * 三条硬约束：
 *  1. **路径越界 fail-closed**：slug 只允许 `^[a-z0-9][a-z0-9-]{0,63}$`；任何解析后落在任务目录
 *     之外的路径一律拒绝（不写、不读、不执行）。
 *  2. **空/损坏文件容错**：读永远不抛；损坏的 `features.json` 会被 `ensure()` 备份后重建，
 *     而不是让主流程崩掉。
 *  3. **零运行时依赖**：只用 node 内置模块（不引第三方、不新增 package.json 依赖）。
 *
 * 与上下文的关系：本类只提供**极简 primer**（当前任务 / 功能完成数 / 下一步 / 验证命令），
 * 不把 progress.md 或历史对话塞回上下文；完整进度是磁盘上的事实源，按需读取。
 */
import {
appendFileSync,
existsSync,
mkdirSync,
writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { ErrorMessage } from '../../foundation/errorMessage.ts';
import { AttestError, ErrorCode } from '../../contracts/errors/attestError.ts';
import { HarnessTexts } from '../core/api/messages.ts';
import { VerifyCommandRunner } from '../util/api/verifyCommand.ts';
import { LongHorizonStateStore, PROGRESS_FILE } from './longHorizonStateStore.ts';
export type { LongHorizonEnsureResult } from "./longHorizonProtocol/longHorizonEnsureResult.ts";
export type { LongHorizonFeature } from "./longHorizonProtocol/longHorizonFeature.ts";
export type { LongHorizonFeatureResult } from "./longHorizonProtocol/longHorizonFeatureResult.ts";
export type { LongHorizonProgressInput } from "./longHorizonProtocol/longHorizonProgressInput.ts";
export type { LongHorizonProtocolOptions } from "./longHorizonProtocol/longHorizonProtocolOptions.ts";
export type { LongHorizonState } from "./longHorizonProtocol/longHorizonState.ts";
export type { LongHorizonVerifyResult } from "./longHorizonProtocol/longHorizonVerifyResult.ts";

import type { LongHorizonState } from "./longHorizonProtocol/longHorizonState.ts";
import type { LongHorizonEnsureResult } from "./longHorizonProtocol/longHorizonEnsureResult.ts";
import type { LongHorizonFeatureResult } from "./longHorizonProtocol/longHorizonFeatureResult.ts";
import type { LongHorizonVerifyResult } from "./longHorizonProtocol/longHorizonVerifyResult.ts";
import type { LongHorizonProgressInput } from "./longHorizonProtocol/longHorizonProgressInput.ts";
import type { LongHorizonProtocolOptions } from "./longHorizonProtocol/longHorizonProtocolOptions.ts";

/** 任务目录名（相对工作区）。 */
const TASKS_DIR = join('.attestkern', 'tasks');
/** POSIX 启动脚本文件名。 */
const INIT_SH = 'init.sh';
/** Windows 启动脚本文件名。 */
const INIT_CMD = 'init.cmd';
/** slug 白名单（不含 `..` / 分隔符 / 绝对路径）。 */
const SLUG_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/u;
/** 单条用户提示写入 progress 的最大字符数。 */
const MAX_PROMPT_CHARS = 400;
/** 功能清单的初始条目上限。 */
const MAX_SEED_FEATURES = 8;

/**
 * 长时程任务状态协议（管理 features/progress/init 三件套）。
 */
export class LongHorizonProtocol {
  /** slug 是否安全。 */
    public static isValidSlug(slug: string): boolean {
    return SLUG_PATTERN.test(slug);
  }

  /** 由会话 id 派生稳定 slug。 */
    public static slugFor(sessionId: string): string {
    const cleaned = sessionId
      .toLowerCase()
      .replace(/[^a-z0-9]+/gu, '-')
      .replace(/^-+/u, '')
      .replace(/-+$/u, '')
      .slice(0, 48);
    return `sess-${cleaned === '' ? 'task' : cleaned}`;
  }

  /** 从提示取任务标题（首个非空行，去 markdown 标记，截断 80 字）。 */
    public static titleOfPrompt(prompt: string): string {
    for (const raw of prompt.split(/\r?\n/u)) {
      const line = raw
        .trim()
        .replace(/^[#>*\s-]+/u, '')
        .trim();
      if (line !== '') return line.length > 80 ? `${line.slice(0, 80)}…` : line;
    }
    return `未命名任务`;
  }

  /** 从提示列表项派生初始功能（去重、最多 8 条）。 */
    public static seedFeaturesFromPrompt(prompt: string): readonly string[] {
    const items: string[] = [];
    for (const raw of prompt.split(/\r?\n/u)) {
      const match = /^\s*(?:[-*+]|\d+[.)])\s+(.+)$/u.exec(raw);
      const text = match?.[1]?.trim();
      if (text === undefined || text === '') continue;
      const normalized = text.length > 120 ? `${text.slice(0, 120)}…` : text;
      if (!items.includes(normalized)) items.push(normalized);
      if (items.length >= MAX_SEED_FEATURES) break;
    }
    return items.length > 0 ? items : [LongHorizonProtocol.titleOfPrompt(prompt)];
  }

  /** 压成一行并截断。 */
    public static oneLine(text: string, limit: number): string {
    const line = text.replace(/\s+/gu, ' ').trim();
    return line.length > limit ? `${line.slice(0, limit)}…` : line;
  }

  /** 工作区根（绝对路径）。 */
  private readonly workspaceRoot: string;
  /** 任务 slug。 */
  private readonly slug: string;
  /** 任务目录绝对路径（构造期计算并校验）。 */
  private readonly directory: string;
  /** slug 是否合法（不合法时全部写操作 fail-closed）。 */
  private readonly valid: boolean;
  /** 构造参数（保留 seed/title/verify 与可注入时钟）。 */
  private readonly options: LongHorizonProtocolOptions;
  /** 状态件存储（文件 IO 与协议语义分离）。 */
  private readonly store: LongHorizonStateStore;

  /**
   * @param options 工作区、slug 与可选的标题/验证命令/初始功能。
   */
  public constructor(options: LongHorizonProtocolOptions) {
    this.options = options;
    this.workspaceRoot = resolve(options.workspaceRoot);
    this.slug = options.slug;
    this.valid = LongHorizonProtocol.isValidSlug(options.slug);
    this.directory = this.valid ? join(this.workspaceRoot, TASKS_DIR, options.slug) : '';
    this.store = new LongHorizonStateStore({
      directory: this.directory,
      valid: this.valid,
      slug: this.slug,
      options,
    });
  }

  /** 任务目录绝对路径（slug 不合法时为空串）。 */
  public get taskDir(): string {
    return this.directory;
  }

  /** slug 是否合法（不合法时所有状态件操作 fail-closed）。 */
  public get available(): boolean {
    return this.valid;
  }

  /**
   * 确保状态件存在（幂等）：缺失即创建，损坏即备份后重建。
   * @returns 创建/修复结果与状态快照；slug 不合法或写盘失败时 `ok:false`。
   */
  public ensure(): LongHorizonEnsureResult {
    if (!this.valid) {
      return {
        ok: false,
        created: false,
        repaired: false,
        reason: `非法任务 slug（拒绝路径越界）：${String(this.slug)}`,
        state: this.read(),
      };
    }
    try {
      mkdirSync(this.directory, { recursive: true });
      const raw = this.store.readFeaturesFile();
      if (raw.corrupt) this.store.backupCorrupt();
      if (!raw.exists || raw.corrupt || raw.data === undefined) {
        this.store.writeFeatures(this.store.defaultFeatures());
      }
      this.store.ensureFile(PROGRESS_FILE, `# 进度日志：${String(this.slug)}\n\n`);
      this.ensureScripts();
      return {
        ok: true,
        created: !raw.exists,
        repaired: raw.corrupt,
        reason: undefined,
        state: this.read(),
      };
    } catch (error) {
      return {
        ok: false,
        created: false,
        repaired: false,
        reason: ErrorMessage.of(error),
        state: this.read(),
      };
    }
  }

  /**
   * 读取状态（永远不抛：缺失/损坏/越界都返回可用快照）。
   * @returns 状态快照。
   */
  public read(): LongHorizonState {
    const raw = this.valid ? this.store.readFeaturesFile() : undefined;
    const data = raw?.data;
    const features = data?.features ?? [];
    const title = data?.title ?? this.options.title ?? '';
    const verifyCommand = this.options.verifyCommand?.trim() || undefined;
    return {
      slug: this.slug,
      taskDir: this.directory,
      title,
      verifyCommand,
      features,
      initialized: data !== undefined,
      corrupt: raw?.corrupt === true,
      progressBytes: this.store.progressBytes(),
    };
  }

  /**
   * 渲染**极简** primer（当前任务 / 功能完成数 / 下一步 / 验证命令）。
   *
   * 刻意不包含 progress.md 全文与历史：长会话的上下文腐烂来自「把一切塞回去」，
   * 这里只给模型四条可执行事实。
   * @returns primer 文本；未初始化（无 features.json）时为空串。
   */
  public renderPrimer(): string {
    const state = this.read();
    if (!state.initialized) {
      return '';
    }
    const total = state.features.length;
    const done = state.features.filter((feature) => feature.passes).length;
    const next = state.features.find((feature) => !feature.passes);
    const nextStep =
      next === undefined
        ? HarnessTexts.longHorizon('primerNextAllDone')
        : `${next.id} · ${next.description}`;
    return [
      HarnessTexts.longHorizon('primerTitle', {
        slug: state.slug,
        suffix:
          state.title === ''
            ? ''
            : HarnessTexts.longHorizon('titleSuffix', { title: state.title }),
      }),
      HarnessTexts.longHorizon('primerProgress', {
        done: String(done),
        total: String(total),
        next: nextStep,
      }),
      HarnessTexts.longHorizon('primerVerify', {
        command: state.verifyCommand === 'npm test' ? 'npm test'
          : state.verifyCommand ? '由宿主执行验证' : HarnessTexts.longHorizon('primerVerifyUnset'),
      }),
      HarnessTexts.longHorizon('primerStateFiles', { slug: state.slug }),
    ].join('\n');
  }

  /**
   * 追加一条进度（append-only；文件过大时保留后半段）。
   * @param entry 结构化进度或一段备注文本。
   * @returns 写入成功为 true（slug 不合法/写盘失败为 false，不抛）。
   */
  public appendProgress(entry: LongHorizonProgressInput | string): boolean {
    if (!this.valid) {
      return false;
    }
    try {
      mkdirSync(this.directory, { recursive: true });
      const path = LongHorizonStateStore.taskPath(this.directory, this.valid, PROGRESS_FILE);
      if (path === undefined) return false;
      appendFileSync(path, this.formatProgress(entry), 'utf8');
      // 2026-11-08 审计 P3：先追加再裁剪，保证**落盘后的字节数**受上限约束（此前先裁后追加，
      // 一次追加就能把文件重新顶过上限）。裁剪按 UTF-8 字节安全切片并原子替换。
      this.store.trimProgressIfNeeded(path);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * 勾选/取消勾选一条功能（原子写回 features.json）。
   * @param featureId 功能 id（如 `F1`）。
   * @param passes 是否完成。
   * @returns 更新结果；文件缺失/损坏/未知 id 时 `ok:false`（fail-closed，不猜）。
   */
  public markFeature(featureId: string, passes: boolean): LongHorizonFeatureResult {
    const raw = this.valid ? this.store.readFeaturesFile() : undefined;
    const data = raw?.data;
    if (data === undefined) {
      return { ok: false, feature: undefined, reason: `features.json 缺失或损坏（先执行 ensure）` };
    }
    const index = data.features.findIndex((feature) => feature.id === featureId);
    if (index < 0) {
      return { ok: false, feature: undefined, reason: `未知功能 id：${String(featureId)}` };
    }
    const features = data.features.map((feature, i) =>
      i === index ? { ...feature, passes } : feature,
    );
    try {
      this.store.writeFeatures({ ...data, features });
      return { ok: true, feature: features[index], reason: undefined };
    } catch (error) {
      return {
        ok: false,
        feature: undefined,
        reason: ErrorMessage.of(error),
      };
    }
  }

  /**
   * 按当前工作区和宿主授权执行一次验证命令。
   * @param options 取消信号；`force` 仅为旧调用方兼容保留（当前实现没有结果缓存，每次都会真跑命令）。
   * @returns 验证结果。
   */
  public async verify(
    options: { readonly force?: boolean | undefined; readonly signal?: AbortSignal | undefined; readonly attemptId?: string | undefined } = {},
  ): Promise<LongHorizonVerifyResult> {
    const command = this.options.verifyCommand?.trim() ?? '';
    if (command === '') return LongHorizonProtocol.notRun(command, '未配置 verifyCommand');
    try {
      options.signal?.throwIfAborted();
      const decision = await this.options.sandbox?.check({ kind: 'command', target: command });
      if (decision?.allowed === false) {
        return { ...LongHorizonProtocol.notRun(command, `验证命令被沙箱拒绝：${decision.reason}`), denied: true };
      }
      const runner = this.options.verificationRunner;
      if (runner === undefined) {
        return LongHorizonProtocol.notRun(command, '未配置受控验证执行器');
      }
      const outcome = await runner.run(
        command, this.workspaceRoot,
        this.options.verifyTimeoutMs ?? VerifyCommandRunner.DEFAULT_TIMEOUT_MS,
        this.options.verifyMaxOutputBytes ?? VerifyCommandRunner.DEFAULT_MAX_OUTPUT_BYTES,
        this.options.sessionId ?? this.slug, options.signal, ...(options.attemptId ? [options.attemptId] : []),
      );
      return {
        ...outcome, command, ran: true, truncated: outcome.truncated === true, error: undefined,
        ok: outcome.exitCode === 0 && !outcome.timedOut && outcome.truncated !== true,
      };
    } catch (error) {
      const unavailable = LongHorizonProtocol.notRun(command, ErrorMessage.of(error));
      return error instanceof AttestError && error.code === ErrorCode.PERMISSION_DENIED
        ? { ...unavailable, denied: true } : unavailable;
    }
  }

  private static notRun(command: string, error: string): LongHorizonVerifyResult {
    return {
      command, ran: false, ok: false, exitCode: null, output: '',
      timedOut: false, truncated: false, error,
    };
  }

  /**
   * 创建缺失的启动脚本（已存在不覆盖，保留用户手改）。
   * @returns 无返回值。
   */
  private ensureScripts(): void {
    const verify = this.read().verifyCommand;
    const shPath = LongHorizonStateStore.taskPath(this.directory, this.valid, INIT_SH);
    if (shPath !== undefined && !existsSync(shPath)) {
      writeFileSync(shPath, this.initScript(verify), { encoding: 'utf8', mode: 0o755 });
    }
    const cmdPath = LongHorizonStateStore.taskPath(this.directory, this.valid, INIT_CMD);
    if (cmdPath !== undefined && !existsSync(cmdPath)) {
      writeFileSync(cmdPath, this.initCommand(verify), 'utf8');
    }
  }

  /**
   * 生成 POSIX 启动脚本内容。
   * @param verify 验证命令（未配置时写一行说明）。
   * @returns 脚本文本。
   */
  private initScript(verify: string | undefined): string {
    return [
      '#!/usr/bin/env bash',
      `# 长时程任务启动/验证脚本（由 LongHorizonProtocol 生成；可手改，缺失时自动重建）`,
      'set -euo pipefail',
      'cd "$(dirname "$0")/../../.."',
      `echo "task: ${this.slug}"`,
      verify === 'npm test' ? 'npm test'
        : verify ? 'echo "Run verification through the host" >&2; exit 1' : 'echo "未配置 verifyCommand（用项目自带测试/脚本验证）"',
      '',
    ].join('\n');
  }

  /**
   * 生成 Windows 启动脚本内容（`init.cmd`）。
   * @param verify 验证命令（未配置时写一行说明）。
   * @returns 脚本文本。
   */
  private initCommand(verify: string | undefined): string {
    return [
      '@echo off',
      `rem 长时程任务启动/验证脚本（由 LongHorizonProtocol 生成；可手改，缺失时自动重建）`,
      'cd /d "%~dp0\\..\\..\\.."',
      `echo task: ${this.slug}`,
      verify === 'npm test' ? 'npm test'
        : verify ? 'echo Run verification through the host & exit /b 1' : 'echo 未配置 verifyCommand（用项目自带测试/脚本验证）',
      '',
    ].join('\r\n');
  }

  /**
   * 把结构化输入格式化为 markdown 段。
   * @param entry 结构化进度或备注字符串。
   * @returns 追加文本（以 `## ` 标题开头）。
   */
  private formatProgress(entry: LongHorizonProgressInput | string): string {
    if (typeof entry === 'string') {
      return `## ${String(new Date(this.options.now?.() ?? Date.now()).toISOString())}\n- 备注: ${String(LongHorizonProtocol.oneLine(entry, MAX_PROMPT_CHARS))}\n`;
    }
    const at = entry.at ?? new Date(this.options.now?.() ?? Date.now());
    const lines = [`## ${at.toISOString()}`];
    if (entry.userPrompt !== undefined && entry.userPrompt.trim() !== '') {
      lines.push(`- 用户提示: ${String(LongHorizonProtocol.oneLine(entry.userPrompt, MAX_PROMPT_CHARS))}`);
    }
    if (entry.toolFailures !== undefined) {
      const names =
        entry.failedTools === undefined || entry.failedTools.length === 0
          ? ''
          : `（${String(entry.failedTools.slice(0, 8).join(', '))}）`;
      lines.push(`- 工具失败: ${String(entry.toolFailures)}${String(names)}`);
    }
    if (entry.verify !== undefined) {
      const detail =
        entry.verifyDetail === undefined || entry.verifyDetail === ''
          ? ''
          : `（${String(LongHorizonProtocol.oneLine(entry.verifyDetail, 160))}）`;
      lines.push(`- 验证: ${String(entry.verify)}${String(detail)}`);
    }
    if (entry.note !== undefined && entry.note.trim() !== '') {
      lines.push(`- 备注: ${String(LongHorizonProtocol.oneLine(entry.note, MAX_PROMPT_CHARS))}`);
    }
    return `${lines.join('\n')}\n`;
  }
}
