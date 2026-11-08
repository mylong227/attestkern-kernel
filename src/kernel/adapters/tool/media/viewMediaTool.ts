import { open, stat } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { TOOL_NAMES } from '../../../../contracts/ports/tool/toolNames.ts';
import { MediaSniffer } from '../../../media/mediaSniffer.ts';
import { RoutingFrameExtractor } from '../../media/routingFrameExtractor.ts';
import type {
  ToolCall,
  ToolContext,
  ToolDefinition,
  ToolResult,
} from '../../../../contracts/ports/tool/tool.ts';
import type { FileAttachment } from '../../../../contracts/ports/model/model.ts';
import type { MediaFrameExtractor } from '../../../../contracts/ports/media/frameExtractor.ts';
import type {
  FrameSelectionPolicy,
  FrameStrategy,
  MediaFrame,
  MediaProbeInfo,
} from '../../../../contracts/ports/media/mediaTypes.ts';
import type { ResolvedMediaOptions } from '../../../config/mediaConfigResolver.ts';
import { WorkspaceGuard } from '../../../util/workspaceGuard.ts';
import { ToolWorkspaceRoot } from '../../../util/toolWorkspaceRoot.ts';
import { ToolTexts } from '../../../util/toolTexts.ts';
import { KernelTexts } from '../../../util/kernelTexts.ts';

/** 嗅探所需的文件头字节数（足以覆盖所有魔数与图片头）。 */
const HEAD_BYTES = 64 * 1024;

/** 构造参数。 */
export interface ViewMediaToolOptions {
  /** 工作区根目录（读取目标必须落在其内）。 */
  readonly workspaceRoot: string;
  /** 帧提取路由。 */
  readonly extractor: MediaFrameExtractor;
  /** 已解析的媒体选项（预算与超时）。 */
  readonly options: ResolvedMediaOptions;
}

/**
 * 媒体抽帧工具：`view_media` —— 让模型「一帧一帧看」动画 GIF 与视频。
 *
 * ## 为什么必须有这个工具（而不是扩展 `view_image`）
 *
 * `view_image` 把整份文件当**一张静态图**交给模型：对动画 GIF 与视频，这等于只看第一帧，
 * 而压缩后的单张字节通常还大到被上限直接拒收。要让模型理解「过程」（动作、转场、
 * 状态迁移、UI 交互），数据通道必须交付**有序多帧 + 每帧时刻**。
 * 两者交付语义不同（一条图 vs 一条时间序列），合并进同一个工具只会让描述与参数
 * 互相污染，故按「静止 / 运动」分成两个工具，且互相给出转介提示。
 *
 * ## 通道
 *
 * 帧走 {@link ToolResult.files}（工具结果事件 → 上下文组装器 → 模型消息），
 * 与 `view_image` 完全同一条通道：组装器把附件作为**一条独立 user 消息**追加在所有
 * tool 消息之后（插在 tool 消息之间会破坏 `assistant(tool_calls)` ↔ `tool` 配对 ⇒ HTTP 400）。
 * 附件的**文件名里带序号与时间点**（`xx#03_t=1.200s.png`）——组装器注入的文本只有文件名，
 * 名字里带时序信息，模型才能在「只看名字」的那条消息里也拿到顺序。
 *
 * ## 诚实边界（写在描述与输出里，而不是藏着）
 *
 * - 视频抽帧需要**本机 ffmpeg**；没有时工具会明确说明「如何装 / 如何配置」，
 *   而不是报一句「失败」让模型反复重试。
 * - 能在多大程度上"看见"取决于模型是否支持图像输入（与本仓 `view_image` 同一前提）。
 * - 任何缩放 / 丢弃 / 裁剪都会写进输出文本（模型据此知道"这帧是缩过的"）。
 */
export class ViewMediaTool {
  /** 工具定义。 */
  public readonly definition: ToolDefinition = {
    name: TOOL_NAMES.viewMedia,
    description: ToolTexts.description(TOOL_NAMES.viewMedia),
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: ToolTexts.parameter(TOOL_NAMES.viewMedia, 'path') },
        start_ms: { type: 'number', description: ToolTexts.parameter(TOOL_NAMES.viewMedia, 'start_ms') },
        end_ms: { type: 'number', description: ToolTexts.parameter(TOOL_NAMES.viewMedia, 'end_ms') },
        max_frames: { type: 'number', description: ToolTexts.parameter(TOOL_NAMES.viewMedia, 'max_frames') },
        strategy: {
          type: 'string',
          enum: ['uniform', 'scene'],
          description: ToolTexts.parameter(TOOL_NAMES.viewMedia, 'strategy'),
        },
      },
      required: ['path'],
    },
  };

  /**
   * @param options 工作区根、提取路由与媒体选项。
   */
  public constructor(private readonly options: ViewMediaToolOptions) {}

  /**
   * 抽帧并把帧作为附件交付。
   *
   * @param call 工具调用（实参含 path / start_ms / end_ms / max_frames / strategy）。
   * @param context 工具上下文（提供会话取消信号；其 workspaceRoot 优先，子智能体据此落到隔离工作树）。
   * @returns 成功时 `output` 为逐帧清单、`files` 为帧附件；失败时 `ok:false` 且 `error` 可行动。
   */
  public async handle(call: ToolCall, context: ToolContext): Promise<ToolResult> {
    const relative = String(call.arguments['path'] ?? '');
    const root = ToolWorkspaceRoot.of(this.options.workspaceRoot, context);
    const guard = new WorkspaceGuard(root);
    if (!guard.isInside(relative)) {
      return {
        callId: call.id,
        ok: false,
        error:
          KernelTexts.get('viewMediaTool.handle.error.1', { arg0: String(relative), arg1: String(root) }) +
          KernelTexts.get('viewMediaTool.handle.error.2'),
      };
    }
    const absolute = guard.resolveSafe(relative);
    const size = await ViewMediaTool.fileSize(absolute);
    if (size === undefined) {
      return {
        callId: call.id,
        ok: false,
        error: KernelTexts.get('viewMediaTool.handle.error.3', { arg0: String(relative) }),
      };
    }
    const head = await ViewMediaTool.readHead(absolute);
    if (head === undefined) {
      return { callId: call.id, ok: false, error: KernelTexts.get('viewMediaTool.handle.error.4', { arg0: String(relative) }) };
    }
    const probe = MediaSniffer.sniff(head, extname(relative).toLowerCase());
    const selection = this.selectionOf(call);
    const result = await this.options.extractor.extract({
      absolutePath: absolute,
      probe,
      selection,
      timeoutMs: this.options.options.timeoutMs,
      ...(context.signal !== undefined ? { signal: context.signal } : {}),
    });
    if (result.frames.length === 0) {
      return {
        callId: call.id,
        ok: false,
        error: ViewMediaTool.failureText(relative, result.probe, result.notes),
      };
    }
    return {
      callId: call.id,
      ok: true,
      output: ViewMediaTool.describe(
        relative,
        size,
        selection,
        result.probe,
        result.frames,
        result.notes,
      ),
      files: result.frames.map((frame) => ViewMediaTool.attachment(relative, frame)),
    };
  }

  /**
   * 由工具实参与配置组装采样约束（实参缺省即用配置值）。
   *
   * @param call 工具调用。
   * @returns 采样与预算约束。
   */
  private selectionOf(call: ToolCall): FrameSelectionPolicy {
    const resolved = this.options.options;
    return {
      strategy: ViewMediaTool.strategyOf(call.arguments['strategy']),
      maxFrames: ViewMediaTool.clamp(
        ViewMediaTool.countOf(call.arguments['max_frames']),
        1,
        resolved.maxFrames,
      ),
      startMs: Math.max(0, ViewMediaTool.countOf(call.arguments['start_ms']) ?? 0),
      endMs: ViewMediaTool.countOf(call.arguments['end_ms']),
      sceneThreshold: resolved.sceneThreshold,
      maxDimension: resolved.maxDimension,
      maxFrameBytes: resolved.maxFrameBytes,
      maxTotalBytes: resolved.maxTotalBytes,
    };
  }

  /**
   * 组织输出文本（逐帧清单 + 生效预算 + 过程说明）。
   *
   * @param relative 源相对路径。
   * @param bytes 源字节数。
   * @param selection 生效的采样约束。
   * @param probe 探测到的元数据。
   * @param frames 交付的帧。
   * @param notes 过程说明。
   * @returns 输出文本。
   */
  private static describe(
    relative: string,
    bytes: number,
    selection: FrameSelectionPolicy,
    probe: MediaProbeInfo,
    frames: readonly MediaFrame[],
    notes: readonly string[],
  ): string {
    const size =
      probe.width === undefined || probe.height === undefined
        ? KernelTexts.get('viewMediaTool.size.text.1')
        : `${String(probe.width)}×${String(probe.height)}`;
    const header =
      KernelTexts.get('viewMediaTool.header.text.1', { arg0: String(relative), arg1: String(probe.kind), arg2: String(probe.container), arg3: String(probe.codec === undefined ? '' : KernelTexts.get('viewMediaTool.header.text.1_3', { arg0: String(probe.codec) })) }) +
      KernelTexts.get('viewMediaTool.header.text.2', { arg0: String(size), arg1: String(bytes) }) +
      KernelTexts.get('viewMediaTool.header.text.3', { arg0: String(ViewMediaTool.seconds(probe.durationMs)), arg1: String(probe.frameCount === undefined ? KernelTexts.get('viewMediaTool.header.text.1_2') : String(probe.frameCount)) }) +
      KernelTexts.get('viewMediaTool.header.text.4', { arg0: String(probe.frameRate === undefined ? KernelTexts.get('viewMediaTool.header.text.2_2') : probe.frameRate.toFixed(2)) }) +
      KernelTexts.get('viewMediaTool.header.text.5', { arg0: String(selection.strategy === 'uniform' ? KernelTexts.get('viewMediaTool.header.text.3_2') : KernelTexts.get('viewMediaTool.header.text.4_2', { arg0: String(selection.sceneThreshold) })) }) +
      KernelTexts.get('viewMediaTool.header.text.6', { arg0: String(selection.startMs), arg1: String(selection.maxFrames) }) +
      KernelTexts.get('viewMediaTool.header.text.7', { arg0: String(selection.maxDimension) });
    const rows = frames
      .map((frame) => {
        const duration =
          frame.durationMs === undefined ? '' : KernelTexts.get('viewMediaTool.duration.text.1', { arg0: String(frame.durationMs) });
        return (
          `  #${String(frame.index)} t=${(frame.timestampMs / 1000).toFixed(3)}s ` +
          `${String(frame.width)}×${String(frame.height)} ${String(frame.bytes.byteLength)}B${duration}`
        );
      })
      .join('\n');
    const total = frames.reduce((sum, frame) => sum + frame.bytes.byteLength, 0);
    const notesText =
      notes.length === 0 ? '' : KernelTexts.get('viewMediaTool.notesText.text.1', { arg0: String(notes.map((note) => `  - ${note}`).join('\n')) });
    return (
      KernelTexts.get('viewMediaTool.describe.result.1', { arg0: String(header), arg1: String(frames.length), arg2: String(total), arg3: String(frames.length - 1) }) +
      `${rows}\n` +
      KernelTexts.get('viewMediaTool.describe.result.2') +
      KernelTexts.get('viewMediaTool.describe.result.3') +
      notesText
    );
  }

  /**
   * 把交付的帧转成附件（文件名携带序号与时间点）。
   *
   * @param relative 源相对路径。
   * @param frame 帧。
   * @returns 文件附件。
   */
  private static attachment(relative: string, frame: MediaFrame): FileAttachment {
    const extension = frame.mediaType === 'image/jpeg' ? 'jpg' : 'png';
    const order = String(frame.index).padStart(2, '0');
    return {
      name: `${basename(relative)}#${order}_t=${(frame.timestampMs / 1000).toFixed(3)}s.${extension}`,
      mediaType: frame.mediaType,
      data: frame.bytes.toString('base64'),
    };
  }

  /**
   * 组织「未能交付任何帧」的错误文本（原因优先取自提取器给出的 `notes`）。
   *
   * 路由层的可行动提示与提取器的失败原因**都**在 `notes` 里，此处只负责拼装，
   * 不重复前置——避免同一句提示出现两遍。
   *
   * @param relative 源相对路径。
   * @param probe 探测到的元数据（`notes` 为空时才用它兜底给转介提示）。
   * @param notes 过程说明（含原因）。
   * @returns 错误文本。
   */
  private static failureText(
    relative: string,
    probe: MediaProbeInfo,
    notes: readonly string[],
  ): string {
    // 路由层在「无实现支持该大类」时**已经**把可行动提示放进了 `notes`（文案单一来源），
    // 故此处只在 `notes` 为空（提取器自身失败且未给原因）时才用路由文案兜底。
    // 曾经这里无条件前置一次 explain ⇒ 同一句话出现两遍，模型会误以为存在两个不同的问题。
    const reason =
      notes.length === 0
        ? RoutingFrameExtractor.explain(probe.kind, probe.container)
        : notes.join(KernelTexts.get('common.separator.semicolon'));
    return KernelTexts.get('viewMediaTool.failureText.result.1', { arg0: String(relative), arg1: String(reason) });
  }

  /**
   * 解析策略实参（非法值回落 `uniform`）。
   *
   * @param raw 原始实参。
   * @returns 采样策略。
   */
  private static strategyOf(raw: unknown): FrameStrategy {
    return raw === 'scene' ? 'scene' : 'uniform';
  }

  /**
   * 解析数值实参（非有限数返回 `undefined`）。
   *
   * @param raw 原始实参。
   * @returns 数值；不可用时为 `undefined`。
   */
  private static countOf(raw: unknown): number | undefined {
    if (typeof raw === 'number' && Number.isFinite(raw)) {
      return raw;
    }
    if (typeof raw === 'string' && raw.trim() !== '') {
      const parsed = Number(raw);
      return Number.isFinite(parsed) ? parsed : undefined;
    }
    return undefined;
  }

  /**
   * 收敛到区间。
   *
   * @param value 候选值（`undefined` 时取上界）。
   * @param min 下界。
   * @param max 上界。
   * @returns 收敛后的整数。
   */
  private static clamp(value: number | undefined, min: number, max: number): number {
    if (value === undefined) {
      return max;
    }
    return Math.min(max, Math.max(min, Math.round(value)));
  }

  /**
   * 秒数展示（未知返回「未知」）。
   *
   * @param ms 毫秒。
   * @returns 展示文本。
   */
  private static seconds(ms: number | undefined): string {
    return ms === undefined ? KernelTexts.get('viewMediaTool.seconds.result.1') : `${(ms / 1000).toFixed(3)}s`;
  }

  /**
   * 读取文件大小。
   *
   * @param absolute 绝对路径。
   * @returns 字节数；读取失败时为 `undefined`。
   */
  private static async fileSize(absolute: string): Promise<number | undefined> {
    try {
      return (await stat(absolute)).size;
    } catch {
      return undefined;
    }
  }

  /**
   * 只读文件头（避免为嗅探把整个大文件读进内存）。
   *
   * @param absolute 绝对路径。
   * @returns 头部字节；读取失败时为 `undefined`。
   */
  private static async readHead(absolute: string): Promise<Buffer | undefined> {
    let handle: Awaited<ReturnType<typeof open>> | undefined;
    try {
      handle = await open(absolute, 'r');
      const buffer = Buffer.alloc(HEAD_BYTES);
      const { bytesRead } = await handle.read(buffer, 0, HEAD_BYTES, 0);
      return buffer.subarray(0, bytesRead);
    } catch {
      return undefined;
    } finally {
      await handle?.close().catch(() => undefined);
    }
  }
}
