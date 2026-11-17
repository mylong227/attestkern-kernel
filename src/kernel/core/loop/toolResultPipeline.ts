import { ErrorMessage } from '../../util/errorMessage.ts';
import type { ToolResult } from '../../../contracts/ports/tool/tool.ts';
import type { FileAttachment } from '../../../contracts/ports/model/model.ts';
import type { ToolResultSpillerPort } from '../../../contracts/ports/context/toolResultSpillerPort.ts';
import type { AttachmentSpillPort } from '../../../contracts/ports/context/attachmentSpillPort.ts';
import type { SupervisorPort } from '../../../contracts/ports/runtime/supervisor.ts';
import type { ToolResultBudgetMeter } from '../../observability/toolResultBudgetMeter.ts';
import {
  EnforcementModeResolver,
  type EnforcementMode,
} from '../../security/enforcementModeResolver.ts';
import type { ContentTrustTier } from '../../security/toolOutputTrust.ts';
import { ToolOutputTrust } from '../../security/toolOutputTrust.ts';
import { PromptInjectionGuard } from '../../security/promptInjectionGuard.ts';
import { HarnessTexts } from '../../util/harnessTexts.ts';
import { SandboxDenial } from '../../security/sandboxDenial.ts';
import { SecretRedactor } from '../../util/secretRedactor.ts';
import { SupervisorHealthSignal } from '../../supervisor/supervisorHealthSignal.ts';
import { log } from '../../util/logger.ts';

/** 工具结果管线装配项（全部为端口/配置，不含会话状态）。 */
export interface ToolResultPipelineOptions {
  /** 外溢器（可选）：超大输出入历史前先落后端，只留有界预览。 */
  readonly spiller?: ToolResultSpillerPort | undefined;
  /** 附件外置端口（可选）：大附件在记录前写盘，内存只留 path。 */
  readonly attachmentSpiller?: AttachmentSpillPort | undefined;
  /** 监督内核（可选）：工具执行成败上报健康信号。 */
  readonly supervisor?: SupervisorPort | undefined;
  /** 注入护栏模式（off / shadow / enforce）。 */
  readonly promptInjectionGuard?: boolean | EnforcementMode | undefined;
  /** 弱证据处置策略（缺省 block）。 */
  readonly promptInjectionGuardWeakPolicy?: 'block' | 'observe' | undefined;
  /** 各信任级的弱证据阈值覆盖（缺省用内置基线）。 */
  readonly promptInjectionGuardThresholds?: Partial<Record<ContentTrustTier, number>> | undefined;
  /** 工具结果预算计量器（M94，可选）：外溢事件入回合账；缺省 undefined = 不计量。 */
  readonly budgetMeter?: ToolResultBudgetMeter | undefined;
}

/** 经脱敏/外溢/注入隔离/附件外置处理后的结果。 */
export interface PreparedToolResult {
  /** 可安全写入事件流的结果（output/error 已打码、沙箱拒绝已标注）。 */
  readonly result: ToolResult;
  /** 记录用附件（已外置为 path；未启用外置时与原结果一致）。 */
  readonly files: readonly FileAttachment[] | undefined;
}

/**
 * 工具结果管线：把「工具原始结果」变成「可记录结果」的全部横切处理收在一处。
 *
 * 固定顺序（每一步都有安全含义，不可随意调换）：
 * 1. **凭据打码**——必须在任何落盘之前，否则 `.env` 一读就同时污染磁盘与事件流；
 * 2. **大输出外溢**——只留有界预览，避免撑爆上下文；
 * 3. **提示注入隔离**——按工具来源信任级扫描，enforce 隔离 / shadow 只记；
 * 4. **沙箱拒绝标注**——失败且命中 OS 沙箱签名时加前缀，便于模型决定是否提权；
 * 5. **附件外置**——大附件写盘，内存事件只留 path；
 * 6. **监督上报**——成功/真实失败上报；策略拒绝与命令非零退出不算工具健康失败。
 */
export class ToolResultPipeline {
  /** 外溢器（可选）。 */
  private readonly spiller: ToolResultSpillerPort | undefined;
  /** 附件外置端口（可选）。 */
  private readonly attachmentSpiller: AttachmentSpillPort | undefined;
  /** 监督内核（可选）。 */
  private readonly supervisor: SupervisorPort | undefined;
  /** 注入护栏模式（构造期解析一次）。 */
  private readonly guardMode: EnforcementMode;
  /** 弱证据处置策略。 */
  private readonly weakPolicy: 'block' | 'observe' | undefined;
  /** 弱证据阈值覆盖。 */
  private readonly thresholds: Partial<Record<ContentTrustTier, number>> | undefined;
  /** 工具结果预算计量器（M94，可选）。 */
  private readonly budgetMeter: ToolResultBudgetMeter | undefined;

  /**
   * @param options 管线装配项（外溢 / 附件 / 监督 / 注入护栏配置）。
   */
  public constructor(options: ToolResultPipelineOptions) {
    this.spiller = options.spiller;
    this.attachmentSpiller = options.attachmentSpiller;
    this.supervisor = options.supervisor;
    this.guardMode = EnforcementModeResolver.modeOf(options.promptInjectionGuard);
    this.weakPolicy = options.promptInjectionGuardWeakPolicy;
    this.thresholds = options.promptInjectionGuardThresholds;
    this.budgetMeter = options.budgetMeter;
  }

  /**
   * 把工具原始结果处理成可记录结果。
   *
   * @param toolName 工具名（来源信任级推断 + 外溢/监督归因）。
   * @param result 工具原始结果。
   * @param sessionId 会话 id（外溢后端定位用）。
   * @returns 处理后的结果与记录用附件。
   */
  public async prepare(
    toolName: string,
    result: ToolResult,
    sessionId: string,
  ): Promise<PreparedToolResult> {
    const redacted = ToolResultPipeline.redactResult(result);
    const stored = await this.spillSafely(toolName, redacted, sessionId);
    const guarded = EnforcementModeResolver.observes(this.guardMode)
      ? this.guardInjection(toolName, stored)
      : stored;
    const annotated = this.annotateDenial(guarded);
    const files = await this.spillAttachments(toolName, sessionId, result.files);
    this.reportHealth(toolName, annotated, result);
    return { result: annotated, files };
  }

  /**
   * 大输出外溢（失败是优化失败而非功能失败：保留打码后的原结果）。
   *
   * 2026-11-08 审计 P2（成功被记成失败）：旧实现 `await this.spiller.apply(...)` 没有兜底，
   * 磁盘抖动/配额满会让 `prepare` 抛错，`StepToolExecutor` 的 catch 随即暂存
   * `ok:false, error:"工具执行异常: <spill 错误>"` —— 一个**副作用已经落地**的成功工具被
   * 改写成失败（模型据此以过时假设重试，监督内核收到假失败信号）。外溢与附件外置同属
   * 旁路优化，失败只告警并降级为「不截断」：失败的只是省 token，不是工具本身。
   * @param toolName 工具名（日志归因）。
   * @param result 已打码的工具结果。
   * @param sessionId 会话 id（外溢后端定位用）。
   * @returns 外溢后的结果；外溢器缺失或抛错时原样返回（引用不变）。
   */
  private async spillSafely(
    toolName: string,
    result: ToolResult,
    sessionId: string,
  ): Promise<ToolResult> {
    if (this.spiller === undefined) {
      return result;
    }
    try {
      const stored = await this.spiller.apply(toolName, result, sessionId);
      // M94：确实发生了替换（引用变化）才计入账——外溢节省 = 原文字节 − 预览字节。
      if (stored !== result && this.budgetMeter !== undefined) {
        const before = ToolResultPipeline.replacedTextOf(result);
        const after = ToolResultPipeline.replacedTextOf(stored);
        if (before !== undefined && after !== undefined) {
          this.budgetMeter.recordSpill(
            Buffer.byteLength(before, 'utf8') - Buffer.byteLength(after, 'utf8'),
          );
        }
      }
      log.debug('tool.spilled', { tool: toolName, ok: result.ok });
      return stored;
    } catch (error) {
      log.warn('tool.spill.failed', {
        tool: toolName,
        sessionId,
        error: ErrorMessage.of(error),
      });
      return result;
    }
  }

  /**
   * 取「模型真正读到的那个字段」的文本（与 `ToolResultSpiller.replace` 的字段选择同源：
   * ok=false 替换 error，否则替换 output）。Meter 归因用，不改变结果。
   * @param result 工具结果。
   * @returns 被替换字段的文本；两字段皆空为 undefined。
   */
  private static replacedTextOf(result: ToolResult): string | undefined {
    if (!result.ok && result.error !== undefined) {
      return result.error;
    }
    return result.output ?? result.error;
  }

  /**
   * 附件外置（失败是优化失败而非功能失败：保留原 files）。
   * @param toolName 工具名（失败日志归因）。
   * @param sessionId 会话 id。
   * @param files 原始附件。
   * @returns 外置后的附件；未启用或失败时与原值一致。
   */
  private async spillAttachments(
    toolName: string,
    sessionId: string,
    files: readonly FileAttachment[] | undefined,
  ): Promise<readonly FileAttachment[] | undefined> {
    if (this.attachmentSpiller === undefined || files === undefined || files.length === 0) {
      return files;
    }
    try {
      return await this.attachmentSpiller.spillFiles(sessionId, files);
    } catch (error) {
      log.warn('tool.attachment.spill_failed', {
        tool: toolName,
        sessionId,
        error: ErrorMessage.of(error),
      });
      return files;
    }
  }

  /**
   * 工具结果健康上报（native + JS 全路径共用）。
   *
   * 策略拒绝（审批/沙箱/监督内核）不算工具健康失败；命令「执行完但非零退出」同理不算——
   * 判定用**原始结果**的 exitCode（外溢/注入护栏可能重建结果对象）。
   *
   * @param toolName 工具名。
   * @param annotated 处理后的结果（策略拒绝判定用）。
   * @param original 原始结果（命令退出码判定用）。
   * @returns 无返回值。
   */
  private reportHealth(toolName: string, annotated: ToolResult, original: ToolResult): void {
    if (this.supervisor === undefined) {
      return;
    }
    if (annotated.ok) {
      this.supervisor.report(toolName, 'success');
      return;
    }
    if (SupervisorHealthSignal.isPolicyDenial(annotated.error, annotated.errorCode)) {
      return;
    }
    if (SupervisorHealthSignal.isCommandOutcome(original)) {
      log.debug('tool.command.nonzero', { tool: toolName, exitCode: original.exitCode });
      return;
    }
    this.supervisor.report(toolName, 'failure', annotated.error);
  }

  /**
   * 对工具结果的自由文本做凭据打码（output / error）。
   * @param result 原始工具结果。
   * @returns 打码后的结果；无命中时原对象（引用不变）。
   */
  private static redactResult(result: ToolResult): ToolResult {
    const output =
      result.output === undefined ? undefined : SecretRedactor.redactText(result.output);
    const error = result.error === undefined ? undefined : SecretRedactor.redactText(result.error);
    if (output === result.output && error === result.error) {
      return result;
    }
    return {
      ...result,
      ...(output !== undefined ? { output } : {}),
      ...(error !== undefined ? { error } : {}),
    };
  }

  /**
   * 提示注入护栏：按工具来源信任级判定；enforce 隔离，shadow/observe 只记不改。
   *
   * @param toolName 工具名（来源推断 + 命中告警用）。
   * @param result 已外溢的工具结果。
   * @returns 按模式处理后的结果；扫描器异常时按 `guardFailureResult` 兜底。
   */
  private guardInjection(toolName: string, result: ToolResult): ToolResult {
    try {
      const guarded = PromptInjectionGuard.guardToolResult(
        result,
        ToolOutputTrust.fromToolName(toolName),
        this.thresholds,
      );
      if (!guarded.blocked) {
        return guarded;
      }
      const hasStrongHit = guarded.hits.some((hit) => hit.severity === 'strong');
      const disposition = EnforcementModeResolver.resolveInjectionDisposition(
        this.guardMode,
        hasStrongHit,
        this.weakPolicy,
      );
      if (disposition === 'shadow' || disposition === 'observe') {
        log.warn(`tool.injection.${disposition}`, {
          tool: toolName,
          tier: guarded.tier,
          hits: guarded.hits.length,
        });
        return result;
      }
      log.warn('tool.injection', {
        tool: toolName,
        tier: guarded.tier,
        hits: guarded.hits.length,
      });
      return guarded;
    } catch {
      return PromptInjectionGuard.guardFailureResult(result, this.guardMode);
    }
  }

  /**
   * 执行期沙箱拒绝标注：失败且命中 OS 沙箱拒绝签名时加前缀。
   * @param result 工具结果。
   * @returns 命中时带前缀的新结果；否则原样返回。
   */
  private annotateDenial(result: ToolResult): ToolResult {
    if (result.ok || result.error === undefined) {
      return result;
    }
    if (SandboxDenial.isLikelySandboxDenied({ message: result.error })) {
      return {
        ...result,
        error: HarnessTexts.runtime('sandboxDenialPrefix', { error: result.error }),
        errorCode: 'sandbox-denial',
      };
    }
    return result;
  }
}
