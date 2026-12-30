import { createHash, randomUUID } from 'node:crypto';
import {
appendFileSync,
existsSync,
mkdirSync,
readFileSync,
renameSync,
rmSync,
statSync,
writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { WorkflowDef } from '../../contracts/ports/autonomy/workflowDef.ts';
import type { WorkflowStepStatus } from '../../contracts/ports/autonomy/workflowStepStatus.ts';
import type { VerificationState } from '../../contracts/ports/runtime/completionGate/verificationState.ts';
import { Canonical } from '../../foundation/canonical.ts';
import { ErrorMessage } from '../../foundation/errorMessage.ts';
import type { WorkflowRunHeader } from "./workflowRunLog/workflowRunHeader.ts";
import { WorkflowSpecError } from './workflowSpecError.ts';
import { WorkflowEvidence } from './workflowRunLog/workflowEvidence.ts';

/** 运行日志目录（位于工作区 `.attestkern` 下，与图定义目录同级）。 */
const RUN_DIR = '.attestkern/graph-runs';

/** 单个运行日志的体积上限：超此大小拒绝整文件读入（fail-closed，避免病态文件 OOM）。 */
const MAX_RUN_BYTES = 8 * 1024 * 1024;

/** 单条步骤产出的写入上限（超限截断并标记；保证单行一定能装进 `MAX_RUN_BYTES`）。 */
const MAX_STEP_OUTPUT_BYTES = 1024 * 1024;
export type { WorkflowRunEndLine } from "./workflowRunLog/workflowRunEndLine.ts";
export type { WorkflowRunHeader } from "./workflowRunLog/workflowRunHeader.ts";
export type { WorkflowRunLine } from "./workflowRunLog/workflowRunLine.ts";
export type { WorkflowRunReplay } from "./workflowRunLog/workflowRunReplay.ts";
export type { WorkflowStepEndLine } from "./workflowRunLog/workflowStepEndLine.ts";
export type { WorkflowStepStartLine } from "./workflowRunLog/workflowStepStartLine.ts";

import type { WorkflowStepEndLine } from "./workflowRunLog/workflowStepEndLine.ts";

import type { WorkflowRunLine } from "./workflowRunLog/workflowRunLine.ts";

import type { WorkflowRunReplay } from "./workflowRunLog/workflowRunReplay.ts";

/**
 * @beta
 * 工作流**运行状态日志**（append-only JSONL）：`<workspace>/.attestkern/graph-runs/<runId>.jsonl`。
 *
 * ## 为什么是「追加日志」而不是 LangGraph 式全量快照
 *
 * 决策记录见 `docs/ARCHITECTURE_UPGRADE_2026-10.md` §3.1「不建议采纳」：每 superstep 全量快照
 * 写放大严重且无界增长；本仓既有的会话持久化哲学就是「**追加日志 + 压缩游标**」。本类沿用同一口径：
 * 每步只写 start / end 两行，续跑时按 id 折叠出「哪些已完成、哪些中断」。
 *
 * ## 崩溃语义（商业级的关键在「诚实」）
 *
 * 进程在写某一行的中途被杀会留下**半截行**：本类在解析时**只容忍最后一行不完整**（正是崩溃现场），
 * 而中间行损坏一律**拒绝加载**（`WorkflowSpecError`）——静默跳过中间损坏会把「丢了一步的产出」
 * 伪装成「那一轮没跑过」，是最危险的故障形态。
 */
export class WorkflowRunLog {
  /**
   * @param workspaceRoot 工作区根（运行日志目录相对它创建）。
   */
  public constructor(private readonly workspaceRoot: string) {}

  /**
   * 生成运行 id（文件名安全：只含 `[A-Za-z0-9_-]`，且带时间戳便于排序）。
   *
   * @param name 工作流名（可选，仅取安全前缀）。
   * @returns 形如 `wf-20261008T101530-1a2b3c` 的 id。
   */
  public static newRunId(name?: string): string {
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '');
    const slug = (name ?? '')
      .replace(/[^A-Za-z0-9_-]/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 24);
    const prefix = slug.length > 0 ? `${slug}-` : '';
    return `wf-${prefix}${stamp}-${randomUUID().slice(0, 6)}`;
  }

  /**
   * 计算规格的稳定哈希（对象键排序后 sha256；数组顺序**保留**——步骤顺序影响同层 tie-break）。
   *
   * @param def 工作流规格。
   * @returns 16 进制 sha256。
   */
  public static hashSpec(def: WorkflowDef): string {
    return createHash('sha256').update(Canonical.stableStringify(def)).digest('hex');
  }

  /**
   * 运行日志文件路径（**不校验存在性**）。
   *
   * @param runId 运行 id（须为 {@link newRunId} 口径的安全串）。
   * @returns 绝对路径。
   */
  public pathOf(runId: string): string {
    return join(this.workspaceRoot, RUN_DIR, `${WorkflowRunLog.requireSafeRunId(runId)}.jsonl`);
  }

  /**
   * 创建一次新运行（写首行）。
   *
   * @param def 工作流规格。
   * @param runId 运行 id（缺省由 {@link newRunId} 生成）。
   * @param maxConcurrency 生效的同层并发上限。
   * @returns 已落盘的首行。
   */
  public create(def: WorkflowDef, runId: string, maxConcurrency: number): WorkflowRunHeader {
    const header: WorkflowRunHeader = {
      t: 'run.start',
      runId: WorkflowRunLog.requireSafeRunId(runId),
      ...(def.name !== undefined ? { name: def.name } : {}),
      specHash: WorkflowRunLog.hashSpec(def),
      maxConcurrency,
      at: new Date().toISOString(),
      spec: def,
    };
    // 覆盖写：**同一个 runId 的新运行不得继承旧运行的状态**（serve 的台账 id 会复用，
    // 而 `read()` 取的是首个 run.start 行——不覆盖就会把两次运行折叠成一次）。
    // 2026-12-12 CR3：轮转段 `.1` 同样是「上一次运行」的历史，必须一并清掉；否则
    // `read()` 把 `.1` 拼在主文件之前，新运行会先读到旧 header/旧 statuses/旧 ended。
    rmSync(`${this.pathOf(header.runId)}.1`, { force: true });
    this.append(header.runId, header, true);
    return header;
  }

  /**
   * 记录某步开始（崩溃恢复的判据）。
   *
   * @param runId 运行 id。
   * @param id 步骤 id。
   * @param attempt 第几次尝试（从 1 起）。
   * @returns 无返回值。
   */
  public appendStepStart(runId: string, id: string, attempt: number, inputHash?: string): void {
    this.append(runId, { t: 'step.start', id, attempt, at: new Date().toISOString(), ...(inputHash ? { inputHash } : {}) });
  }

  /**
   * 记录某步终态。
   *
   * @param runId 运行 id。
   * @param line 终态行（除 `t`/`at` 外的字段，`at` 由本方法补）。
   * @returns 无返回值。
   */
  public appendStepEnd(runId: string, line: Omit<WorkflowStepEndLine, 't' | 'at'>): void {
    // 2026-12-12 CR2 M15：单行产出也必须封顶（否则一条 100 MB 输出就足以撑爆日志，
    // 轮转也救不回——整行必须能装进一次读取上限）。
    const output = line.output !== undefined && Buffer.byteLength(line.output, 'utf8') > MAX_STEP_OUTPUT_BYTES
      ? `${WorkflowRunLog.truncateUtf8(line.output, MAX_STEP_OUTPUT_BYTES)}\n…[步骤产出超过 ${String(MAX_STEP_OUTPUT_BYTES)} 字节，日志已截断]`
      : line.output;
    this.append(runId, {
      t: 'step.end',
      ...line,
      ...(output === undefined ? {} : { output }),
      at: new Date().toISOString(),
    });
  }

  /**
   * 按 UTF-8 字节截断文本（不切断多字节序列）。
   * @param text 原文本。
   * @param maxBytes 字节上限。
   * @returns 截断后的文本。
   */
  private static truncateUtf8(text: string, maxBytes: number): string {
    const sliced = Buffer.from(text, 'utf8').subarray(0, maxBytes).toString('utf8');
    return sliced.replace(/\uFFFD+$/u, '');
  }

  /**
   * 记录整体结束。
   *
   * @param runId 运行 id。
   * @param ok 整体是否成功。
   * @returns 无返回值。
   */
  public appendRunEnd(runId: string, ok: boolean): void {
    this.append(runId, { t: 'run.end', ok, at: new Date().toISOString() });
  }

  /**
   * 读取并折叠一次运行的状态（续跑入口）。
   *
   * @param runId 运行 id。
   * @returns 回放状态。
   * @throws WorkflowSpecError 日志不存在 / 超限 / 首行非法 / 中间行损坏 / 规格哈希自校验失败时抛出。
   */
  public read(runId: string): WorkflowRunReplay {
    const path = this.pathOf(runId);
    if (!existsSync(path)) {
      throw new WorkflowSpecError(`找不到运行日志：${String(path)}（runId 是否正确？）`);
    }
    // 2026-12-12 CR2 M15：追加端会按上限轮转出 `.1`；读取按「旧 → 新」拼接，
    // 否则超过 8 MiB 的 run 永久无法续跑。
    const segments = [`${path}.1`, path].filter((candidate) => existsSync(candidate));
    const lines: string[] = [];
    for (const segment of segments) {
      const size = statSync(segment).size;
      if (size > MAX_RUN_BYTES) {
        throw new WorkflowSpecError(
          `运行日志过大（${String(Math.round(size / 1024 / 1024))}MB > ${String(MAX_RUN_BYTES / 1024 / 1024)}MB）：${String(segment)}`,
        );
      }
      lines.push(
        ...readFileSync(segment, 'utf8')
          .split('\n')
          .map((entry) => entry.trim())
          .filter((entry) => entry.length > 0),
      );
    }
    const parsed = WorkflowRunLog.parseAll(lines, path);
    const header = parsed.find((line) => line.t === 'run.start') as WorkflowRunHeader | undefined;
    if (header === undefined) {
      throw new WorkflowSpecError(`运行日志缺少 run.start 首行：${String(path)}`);
    }
    // 2026-12-12 CR3：拼接 `.1` 后必须确认首行确实属于本次请求的 runId——
    // 目录被人复制/复用 runId 时，不能把别人的 header 当自己的规格跑。
    if (header.runId !== runId) {
      throw new WorkflowSpecError(
        `运行日志首行 runId 与请求不符（${String(header.runId)} ≠ ${String(runId)}）：拒绝按别人的运行续跑`,
      );
    }
    if (WorkflowRunLog.hashSpec(header.spec) !== header.specHash) {
      throw new WorkflowSpecError(
        `运行日志自校验失败（specHash 与内嵌 spec 不一致，文件可能被外部改动）：${String(path)}`,
      );
    }
    return WorkflowRunLog.fold(header, parsed);
  }

  /**
   * 追加一行（目录按需创建；写失败**不吞**——运行状态丢失必须让调用方知道）。
   *
   * @param runId 运行 id。
   * @param line 待写行。
   * @param overwrite 是否覆盖既有文件（仅 {@link create} 首行使用：同 id 的新运行不得继承旧状态）。
   * @returns 无返回值。
   */
  private append(runId: string, line: WorkflowRunLine, overwrite = false): void {
    const path = this.pathOf(runId);
    const dir = join(this.workspaceRoot, RUN_DIR);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }
    const text = `${JSON.stringify(line)}\n`;
    if (overwrite) {
      writeFileSync(path, text, 'utf8');
      return;
    }
    // 2026-12-12 CR2 M15：追加端有上限——超限即轮转出 `.1`（保留 run.start 首行在新文件，
    // 读取端按「.1 → 主文件」拼接）。旧实现只写不查，读取端 8 MiB 硬顶会让 run 永久不可续跑。
    const bytes = Buffer.byteLength(text, 'utf8');
    const rotated = `${path}.1`;
    if (existsSync(path) && statSync(path).size + bytes > MAX_RUN_BYTES) {
      const header = readFileSync(path, 'utf8')
        .split('\n')
        .find((entry) => entry.trim() !== '' && entry.includes('"t":"run.start"'));
      rmSync(rotated, { force: true });
      renameSync(path, rotated);
      if (header !== undefined) writeFileSync(path, `${header}\n`, 'utf8');
    }
    appendFileSync(path, text, 'utf8');
  }

  /**
   * 解析全部行：**只容忍最后一行不完整**（崩溃现场），中间损坏即抛。
   *
   * @param lines 非空行数组。
   * @param path 日志路径（错误定位用）。
   * @returns 解析后的行。
   * @throws WorkflowSpecError 中间行不可解析时抛出。
   */
  private static parseAll(lines: readonly string[], path: string): readonly WorkflowRunLine[] {
    const out: WorkflowRunLine[] = [];
    for (let index = 0; index < lines.length; index += 1) {
      try {
        out.push(JSON.parse(lines[index]!) as WorkflowRunLine);
      } catch (error) {
        const isLast = index === lines.length - 1;
        if (isLast) {
          break; // 崩溃时写了一半的最后一行：容忍，且不静默丢中间数据。
        }
        throw new WorkflowSpecError(
          `运行日志第 ${String(index + 1)} 行损坏（非末行，拒绝加载以免丢步）：${String(path)}｜${String(ErrorMessage.of(error))}`,
        );
      }
    }
    return out;
  }

  /**
   * 把行序列折叠为回放状态。
   *
   * @param header 首行。
   * @param lines 已解析行。
   * @returns 回放状态。
   */
  private static fold(
    header: WorkflowRunHeader,
    lines: readonly WorkflowRunLine[],
  ): WorkflowRunReplay {
    const recovery = new Map<string, NonNullable<WorkflowStepEndLine['recovery']>>();
    const statuses = new Map<string, WorkflowStepStatus>();
    const outputs = new Map<string, string>();
    const truncated = new Set<string>();
    const aborted = new Set<string>();
    const verification = new Map<string, VerificationState>();
    const evidence = new Map<string, WorkflowEvidence>();
    const interrupted = new Set<string>();
    const started = new Set<string>();
    const inputHashes = new Map<string, string>();
    const artifacts = new Map<string, string | null>();
    const attempts = new Map<string, number>();
    let ended = false;
    for (const line of lines) {
      if (line.t === 'step.start') {
        attempts.set(line.id, Math.max(attempts.get(line.id) ?? 0, line.attempt));
        interrupted.add(line.id);
        started.add(line.id);
        if (line.inputHash !== undefined) inputHashes.set(line.id, line.inputHash);
        // **新的尝试作废上一次终态**（2026-10-08 判据抓到的真缺陷）：某步先 `done`、随后又出现一条
        // `step.start`（= 又跑了一次且结果未知）时，续跑若仍复用旧产出，就是把「上一次尝试的结论」
        // 当成「当前事实」——而那次重跑可能已经改过工作区。故 start 到达即清掉该步的终态与产出，
        // 交给本次运行重跑；可信的终态只认**最后一条** `step.end`。
        statuses.delete(line.id);
        outputs.delete(line.id);
        truncated.delete(line.id);
        aborted.delete(line.id);
        verification.delete(line.id);
        evidence.delete(line.id);
        continue;
      }
      if (line.t === 'step.end') {
        if (line.status === 'done' && !line.truncated && !line.aborted &&
          line.verificationState !== 'failed' && line.verificationState !== 'unverified' && !line.evidence?.blocked) {
          artifacts.set(line.id, line.artifact ?? null);
        }
        attempts.set(line.id, Math.max(attempts.get(line.id) ?? 0, line.attempt));
        if (line.recovery) recovery.set(line.id, line.recovery);
        else if (line.status === 'done') recovery.delete(line.id);
        statuses.delete(line.id);
        statuses.set(line.id, line.status);
        interrupted.delete(line.id);
        if (line.status === 'done' && line.output !== undefined) {
          outputs.set(line.id, line.output);
        } else {
          outputs.delete(line.id);
        }
        // 2026-12-12 CR2 H5：终态为 done 不代表「完成了」——截断/熔断/验证失败必须原样回放。
        if (line.truncated === true) truncated.add(line.id); else truncated.delete(line.id);
        if (line.aborted === true) aborted.add(line.id); else aborted.delete(line.id);
        if (line.verificationState === undefined) verification.delete(line.id);
        else verification.set(line.id, line.verificationState);
        if (line.evidence === undefined) evidence.delete(line.id);
        else evidence.set(line.id, WorkflowEvidence.decode(line.evidence));
        continue;
      }
      if (line.t === 'run.end') {
        ended = true;
      }
    }
    return { header, statuses, outputs, truncated, aborted, verification, interrupted, started, inputHashes, attempts, ended, recovery, artifacts,
      ...(evidence.size ? { evidence } : {}) };
  }

  /**
   * 校验 runId 的文件名安全性（拒绝路径穿越与非法字符）。
   *
   * @param runId 运行 id。
   * @returns 原样返回合法 id。
   * @throws WorkflowSpecError 非法时抛出。
   */
  private static requireSafeRunId(runId: string): string {
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(runId)) {
      throw new WorkflowSpecError(
        `runId 非法（只允许 [A-Za-z0-9_-] 且长度 ≤80）：${String(JSON.stringify(runId))}`,
      );
    }
    return runId;
  }
}
