/**
 * 内核哨兵（M55）：`kernel.diagnostics()` 的探测器——七分区 fail-soft 健康报告。
 *
 * 三条纪律：
 *  1. **absent ≠ degraded**：能力未配置如实报 absent（不是病）；探测到的异常才 degraded；
 *  2. **fail-soft 不静默**：子探测抛错 ⇒ 该分区 degraded + `SENTINEL_SECTION_FAILED`
 *     （诊断器不能成为第二个故障源，但绝不吞错——问题码必在）；
 *  3. **只读**：哨兵不取消会话、不写账本、不改状态——纯观测。
 */
import type { BudgetHealthDetail } from '../../contracts/ports/composition/kernelHealth/budgetHealthDetail.ts';
import type { ContextHealthDetail } from '../../contracts/ports/composition/kernelHealth/contextHealthDetail.ts';
import type { KernelHealthReport } from '../../contracts/ports/composition/kernelHealth/kernelHealthReport.ts';
import type { KernelHealthSection } from '../../contracts/ports/composition/kernelHealth/kernelHealthSection.ts';
import type { PluginsHealthDetail } from '../../contracts/ports/composition/kernelHealth/pluginsHealthDetail.ts';
import type { ReceiptsHealthDetail } from '../../contracts/ports/composition/kernelHealth/receiptsHealthDetail.ts';
import type { SandboxHealthDetail } from '../../contracts/ports/composition/kernelHealth/sandboxHealthDetail.ts';
import type { SessionsHealthDetail } from '../../contracts/ports/composition/kernelHealth/sessionsHealthDetail.ts';
import type { TelemetryHealthDetail } from '../../contracts/ports/composition/kernelHealth/telemetryHealthDetail.ts';
import type { RuntimeTelemetryPort } from '../../contracts/ports/runtime/runtimeTelemetry/runtimeTelemetryPort.ts';
import { API_VERSION } from '../../contracts/version.ts';
import { SemanticRecallConfigValidator } from '../config/semanticRecallConfigValidator.ts';
import type { KernelSentinelInput } from "./kernelSentinel/kernelSentinelInput.ts";
export type { KernelSentinelInput } from "./kernelSentinel/kernelSentinelInput.ts";

import type { SectionResult } from "./kernelSentinel/sectionResult.ts";

export class KernelSentinel {
  /** 进程起点（uptimeMs 基准；哨兵创建时刻即内核可用时刻的近似）。 */
  private readonly startedAt: number = Date.now();

  /**
   * @param input 内核引用（只读使用）。
   */
  public constructor(private readonly input: KernelSentinelInput) {}

  /**
   * 产出健康报告（七分区固定序；任何分区异常不阻断其它分区）。
   * @returns 机读报告（含人读 summary）。
   */
  public report(): KernelHealthReport {
    const sections: KernelHealthSection[] = [
      this.toSection('receipts', () => this.receiptsSection()),
      this.toSection('telemetry', () => this.telemetrySection()),
      this.toSection('budget', () => this.budgetSection()),
      this.toSection('sessions', () => this.sessionsSection()),
      this.toSection('plugins', () => this.pluginsSection()),
      this.toSection('sandbox', () => this.sandboxSection()),
      this.toSection('context', () => this.contextSection()),
    ];
    return {
      generatedAt: new Date().toISOString(),
      version: API_VERSION,
      uptimeMs: Date.now() - this.startedAt,
      sections,
      summary: KernelSentinel.summarize(sections),
    };
  }

  /** 单分区 fail-soft 包装：探测函数抛错 ⇒ degraded + 问题码（绝不外泄中断其它分区）。 */
  private toSection(
    name: string,
    probe: () => SectionResult,
  ): KernelHealthSection {
    let result: SectionResult;
    try {
      result = probe();
    } catch (error) {
      result = {
        status: 'degraded',
        problems: [
          {
            code: 'SENTINEL_SECTION_FAILED',
            detail: `${name}: ${ErrorMessage.of(error)}`,
          },
        ],
      };
    }
    return { name, status: result.status, problems: result.problems, ...(result.detail !== undefined ? { detail: result.detail } : {}) };
  }

  /** receipts 分区：handle 在 ⇒ 链尾事实；缺 ⇒ absent。 */
  private receiptsSection(): SectionResult {
    const receipts = this.input.kernel.receipts;
    if (receipts === undefined) {
      return { status: 'absent', problems: [] };
    }
    const detail: ReceiptsHealthDetail = {
      issuerId: receipts.issuerId,
      count: receipts.chain.length(),
      signed: receipts.signed,
      anchored: receipts.anchored,
      persisted: receipts.persisted,
    };
    return { status: 'ok', problems: [], detail };
  }

  /** telemetry 分区：端口在 ⇒ 哈希链 verify；缺 ⇒ absent。 */
  private telemetrySection(): SectionResult {
    const telemetry: RuntimeTelemetryPort | undefined = this.input.kernel.telemetry;
    if (telemetry === undefined) {
      return { status: 'absent', problems: [] };
    }
    const report = telemetry.verify();
    const detail: TelemetryHealthDetail = {
      chainState: report.state,
      chainOk: report.ok,
      legacy: report.legacy,
      chainFieldsMissing: report.chainFieldsMissing,
      count: report.count,
    };
    // R4/p01-3：**只有 `verified` 才是健康**。旧实现把 `ok: null`（旧格式，或被抹掉链字段）
    // 直接读成绿——拥有遥测写权限的角色删掉每行 seq/prev/hash 即可让篡改降级成「不可校验」。
    // 现在 `unverifiable` 与 `broken` 都降级，只是机读码不同（不可校验不是一个可以忽略的态）。
    if (report.state === 'broken') {
      return {
        status: 'degraded',
        problems: [
          {
            code: 'TELEMETRY_CHAIN_BROKEN',
            detail: `state=${report.state} brokenAt=${String(report.brokenAt ?? '?')} reason=${String(report.reason ?? '')}`,
          },
        ],
        detail,
      };
    }
    if (report.state === 'unverifiable') {
      return {
        status: 'degraded',
        problems: [
          {
            code: 'TELEMETRY_CHAIN_UNVERIFIABLE',
            detail: `state=${report.state} legacy=${String(report.legacy)} count=${String(report.count)} reason=${String(report.reason ?? '')}`,
          },
        ],
        detail,
      };
    }
    return { status: 'ok', problems: [], detail };
  }

  /** budget 分区：未配置硬预算 ⇒ absent；已配置 ⇒ 花费/剩余（BudgetedModel 经哨兵输入注入，缺则只报配置）。 */
  private budgetSection(): SectionResult {
    const snapshot = this.input.budgetSnapshot;
    const limitUsd = this.input.kernel.config.costBudgetUsd;
    if (limitUsd === undefined && snapshot === undefined) {
      return { status: 'absent', problems: [] };
    }
    const detail: BudgetHealthDetail = {
      limitUsd,
      spentUsd: snapshot?.spentUsd,
      remainingUsd: snapshot?.remainingUsd,
      exceeded: snapshot?.exceeded,
    };
    if (snapshot?.exceeded === true) {
      return {
        status: 'degraded',
        problems: [{ code: 'BUDGET_EXCEEDED', detail: `limit=${String(limitUsd)}` }],
        detail,
      };
    }
    return { status: 'ok', problems: [], detail };
  }

  /** sessions 分区：在跑会话清单（只读观测）。 */
  private sessionsSection(): SectionResult {
    const running = this.input.kernel.agent.runningSessionIds();
    const detail: SessionsHealthDetail = { running: [...running] };
    return { status: 'ok', problems: [], detail };
  }

  /** plugins 分区：栈未装配 ⇒ absent；在 ⇒ 插件计数。 */
  private pluginsSection(): SectionResult {
    const stack = this.input.kernel.config.pluginStack;
    if (stack === undefined) {
      return { status: 'absent', problems: [] };
    }
    const detail: PluginsHealthDetail = { count: stack.names().length };
    return { status: 'ok', problems: [], detail };
  }

  /** sandbox 分区：沙箱名（总有——fail-closed 默认档也是实name）。 */
  private sandboxSection(): SectionResult {
    const detail: SandboxHealthDetail = { name: this.input.kernel.runtime.sandbox.name };
    return { status: 'ok', problems: [], detail };
  }

  /**
   * context 分区（M61 引入，M64 扩展）：语义召回诚实标记 + prompt cache 读数。
   * requested（配置/env）与 active（嵌入端口在位）分开呈现；requested && !active ⇒
   * degraded + `SEMANTIC_RECALL_DEGRADED`（BM25-only 降档，不静默假装语义在位）。
   * 缓存读数为 detail 级信息（absent ≠ degraded：没有观测不是病）。
   */
  private contextSection(): SectionResult {
    const requested = SemanticRecallConfigValidator.requested(
      this.input.kernel.config.semanticRecall,
    );
    const active = this.input.kernel.runtime.embedding !== undefined;
    const cache = this.input.cacheReadout?.();
    const budget = this.input.budgetReadout?.();
    const detail: ContextHealthDetail = {
      semanticRecall: { requested, active },
      ...(cache !== undefined ? { cache } : {}),
      ...(budget !== undefined ? { budget } : {}),
    };
    if (requested && !active) {
      return {
        status: 'degraded',
        problems: [
          {
            code: 'SEMANTIC_RECALL_DEGRADED',
            detail: 'semanticRecall requested=on but embedding port absent (BM25-only fallback)',
          },
        ],
        detail,
      };
    }
    if (!requested && !active && cache === undefined) {
      return { status: 'absent', problems: [], detail };
    }
    return { status: 'ok', problems: [], detail };
  }

  /** 一行摘要：全 ok ⇒ `ok`；否则 `degraded(分区:码,…)`（absent 不进摘要——不是病）。 */
  private static summarize(sections: readonly KernelHealthSection[]): string {
    const degraded = sections.flatMap((section) =>
      section.problems.map((problem) => `${section.name}:${problem.code}`),
    );
    return degraded.length === 0 ? 'ok' : `degraded(${degraded.join(',')})`;
  }
}

import { ErrorMessage } from '../../foundation/errorMessage.ts';
