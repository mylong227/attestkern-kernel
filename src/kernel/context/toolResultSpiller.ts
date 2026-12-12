import type { ToolResultSpillerPort } from '../../contracts/ports/context/toolResultSpillerPort.ts';
import type { SpillPort } from '../../contracts/ports/memory/spill/spillPort.ts';
import type { ToolResult } from '../../contracts/ports/tool/tool/toolResult.ts';
import { TOOL_NAMES } from '../../contracts/ports/tool/toolNames.ts';
import { HarnessTexts } from '../util/harnessTexts/harnessTexts.ts';
import { ObservationCompressor } from './observationCompressor.ts';
import { SpillPolicy } from './spillPolicy.ts';
import type { SpillerOptions } from "./toolResultSpiller/spillerOptions.ts";
export type { SpillerOptions } from "./toolResultSpiller/spillerOptions.ts";

/** 默认豁免：读回工具本身。 */
const DEFAULT_EXEMPT: readonly string[] = [TOOL_NAMES.spillRead];

/** 需要「错误优先」压缩预览的工具（命令/搜索输出最容易长且含失败行）。 */
const COMPRESSED_TOOLS: ReadonlySet<string> = new Set([
  TOOL_NAMES.shell,
  TOOL_NAMES.shellJob,
  TOOL_NAMES.shellInteractive,
  TOOL_NAMES.grep,
]);

/**
 * @beta
 * 工具结果外溢器：把超大输出换为「有界预览 + 定位符」，避免撑爆模型上下文。
 *
 * 契约声明见 `ports/context/toolResultSpillerPort.ts`（G25 收尾：端口归 ports，本类为其实现）。
 */
export class ToolResultSpiller implements ToolResultSpillerPort {
  private readonly policy: SpillPolicy;
  private readonly exempt: readonly string[];
  /** 按工具覆盖的策略（空 Map = 全部走全局策略）。 */
  private readonly toolPolicies: ReadonlyMap<string, SpillPolicy>;

  public constructor(
    private readonly port: SpillPort,
    options: SpillerOptions,
  ) {
    this.policy = new SpillPolicy(options);
    this.exempt = options.exemptTools ?? DEFAULT_EXEMPT;
    const perTool = new Map<string, SpillPolicy>();
    for (const [tool, override] of Object.entries(options.toolPolicies ?? {})) {
      perTool.set(tool, new SpillPolicy(override));
    }
    this.toolPolicies = perTool;
  }

  /**
   * 未超阈值或命中豁免则原样返回；否则外溢**应当外溢的那个字段**并替换为预览 + 读回指引。
   *
   * 2026-12-12 CR5 P2（R4-p14-3）：字段选择按 `ContextAssembler.toolContentOf` 的渲染口径——
   * 失败看 `error`、成功看 `output`。旧实现先取 `output ?? error`，失败时把 **output 的预览写进
   * error**：失败原因被覆盖、模型看到的是「大输出的开头」；且被外溢的 output 原文仍留在结果里，
   * 存档比外溢前更大。现在的语义：
   *  - 渲染字段先判：失败时 `error` 原文只可能被**它自己的**预览替换，绝不被 output 预览覆盖；
   *  - 另一字段仅在自身超阈值时外溢（否则原样保留，与端口契约「另一字段原样保留」一致）。
   */
  public async apply(toolName: string, result: ToolResult, sessionId: string): Promise<ToolResult> {
    const policy = this.toolPolicies.get(toolName) ?? this.policy;
    if (this.exempt.includes(toolName)) {
      return result;
    }
    const field = ToolResultSpiller.spillableFieldOf(result, policy);
    if (field === undefined) {
      return result;
    }
    const content = result[field];
    if (content === undefined) {
      return result;
    }
    const handle = await this.port.spill(content, sessionId);
    const text = this.render(content, handle.id, handle.bytes, toolName, policy);
    return { ...result, [field]: text };
  }

  /**
   * 选出本轮要外溢的字段（渲染字段优先，另一字段兜底）。
   * @param result 工具结果。
   * @param policy 该工具生效的策略。
   * @returns 字段名；都不需要外溢时为 undefined。
   */
  private static spillableFieldOf(
    result: ToolResult,
    policy: SpillPolicy,
  ): 'output' | 'error' | undefined {
    // 失败结果的渲染字段是 error（`ContextAssembler.toolContentOf` 的 error ?? output 口径）。
    const order: readonly ('output' | 'error')[] = result.ok ? ['output', 'error'] : ['error', 'output'];
    for (const field of order) {
      const value = result[field];
      if (value !== undefined && policy.needsSpill(value)) {
        return field;
      }
    }
    return undefined;
  }

  /** 渲染给模型的替代文本：有界预览 + 省略量 + 读回指引。
   * @param content 原始内容
   * @param spillId 外溢 id
   * @param bytes 原始字节数
   * @param toolName 工具名（决定是否启用错误优先预览）
   * @param policy 该工具生效的策略（全局或按工具覆盖）
   * @returns 模型可见的预览文本
   */
  private render(
    content: string,
    spillId: string,
    bytes: number,
    toolName: string,
    policy: SpillPolicy,
  ): string {
    const source = COMPRESSED_TOOLS.has(toolName)
      ? ObservationCompressor.preview(content, {
          maxChars: Math.max(2_000, policy.preview(content).length),
        })
      : content;
    const preview = policy.preview(source);
    const hidden = bytes - policy.byteLength(preview);
    return HarnessTexts.context('spillNotice', {
      preview,
      hidden: String(hidden),
      spillId,
    });
  }
}
