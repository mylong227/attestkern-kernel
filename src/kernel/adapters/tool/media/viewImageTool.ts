/**
 * 图片读取工具（P2-⑬）：`view_image`。
 *
 * 为什么需要：E1 的纯 TS CDP 截图能力此前**只存在于测试里**，没有产品化成工具——
 * 也就是说模型能"让测试截一张图"，却不能**自己看图**（UI 还原、图表判读、报错截图归因都做不到）。
 *
 * 通道（关键设计）：图片不是塞进 `output` 文本（那只能给模型一段 base64 噪声），
 * 而是走 {@link ToolResult.files} → 工具结果事件 → 上下文组装器 → 模型消息。
 * 组装器会把附件作为**一条独立 user 消息**追加在所有 tool 消息之后（详见
 * `ContextAssembler.flushPendingAttachments` 的说明：插在 tool 消息之间会破坏配对）。
 *
 * 边界（诚实声明，不粉饰）：
 * - 能否真的"看见"取决于**模型适配器是否支持图像输入**（本仓 openai-compatible / anthropic
 *   适配器均支持 user 消息携带图像）。不支持图像输入的模型只会看到一行文字说明。
 * - 超大图片：装配了缩放端口（sharp 适配器）时按「长边 + 单图字节」预算收敛后再交付
 *   （并如实说明缩过）；未装配或缩放不可行时**拒绝而不是静默压缩**。
 */
import { ErrorMessage } from '../../../util/errorMessage.ts';
import { TOOL_NAMES } from '../../../../contracts/ports/tool/toolNames.ts';
import { readFile, stat } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import type {
  ToolCall,
  ToolContext,
  ToolDefinition,
  ToolResult,
} from '../../../../contracts/ports/tool/tool.ts';
import type { FileAttachment } from '../../../../contracts/ports/model/model.ts';
import type { ImageResizeOutcome, ImageResizerPort } from '../../../../contracts/ports/media/imageResizer.ts';
import { ImageProbe } from '../../../util/imageProbe.ts';
import { WorkspaceGuard } from '../../../util/workspaceGuard.ts';
import { ToolWorkspaceRoot } from '../../../util/toolWorkspaceRoot.ts';
import { ToolTexts } from '../../../util/toolTexts.ts';
import { KernelTexts } from '../../../util/kernelTexts.ts';

/** 单张图片的字节上限：5 MiB（base64 后约 6.7 MiB，是常见端点单图上限之内的保守值）。 */
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/**
 * 读前硬上限：64 MiB（2026-11-10 内存审计）。
 *
 * 原实现先 `readFile` 整读、之后才判 5 MiB——工作区里任意大的文件（模型自己刚写出的
 * 日志/产物、伪装的 .png）会被整份读进内存后才拒绝，一次调用即可造成 GB 级尖峰/OOM。
 * 正常图片远小于此；超过即读前拒绝（缩放端口也救不了 GB 级文件）。
 */
const MAX_IMAGE_READ_BYTES = 64 * 1024 * 1024;

/** 图片长边上限（像素）：超限即缩放——大图全尺寸进上下文是纯 token 浪费，
 * 而主流视觉端点在 ~1500px 长边附近已无额外收益。仅在装配了缩放端口时生效。 */
const MAX_LONG_EDGE = 1568;

/**
 * 图片读取工具：把工作区内的图片作为附件交给模型。
 */
export class ViewImageTool {
  /** 读前硬上限（字节）：公开为判据常量，测试与业务方共用同一口径。 */
  public static readonly MAX_READ_BYTES = MAX_IMAGE_READ_BYTES;
  /** 工具定义。 */
  public readonly definition: ToolDefinition = {
    name: TOOL_NAMES.viewImage,
    description: ToolTexts.description(TOOL_NAMES.viewImage),
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: ToolTexts.parameter(TOOL_NAMES.viewImage, 'path') },
      },
      required: ['path'],
    },
  };

  /**
   * @param workspaceRoot 工作区根目录（读取目标必须落在其内，越界即拒绝）。
   * @param resizer 图片缩放端口（可选；缺省为「无缩放」的历史行为——超限即拒绝）。
   */
  public constructor(
    private readonly workspaceRoot: string,
    private readonly resizer?: ImageResizerPort | undefined,
  ) {}

  /**
   * 读取图片并构造附件结果。
   *
   * @param call 工具调用（实参含 path）。
   * @param context 工具上下文（其 workspaceRoot 优先——子智能体据此落到隔离工作树）。
   * @returns 成功时 `output` 为元数据、`files` 为图片附件；越界 / 非图片 / 读取失败时 ok:false。
   */
  public async handle(call: ToolCall, context: ToolContext): Promise<ToolResult> {
    const relative = String(call.arguments['path'] ?? '');
    const root = ToolWorkspaceRoot.of(this.workspaceRoot, context);
    const guard = new WorkspaceGuard(root);
    if (!guard.isInside(relative)) {
      return {
        callId: call.id,
        ok: false,
        error:
          KernelTexts.get('viewImageTool.handle.error.1', { arg0: String(relative), arg1: String(root) }) +
          KernelTexts.get('viewImageTool.handle.error.2'),
      };
    }
    const absolute = resolve(root, relative);
    // 读前 stat：超大文件直接拒绝，绝不为「先读后判」付整份内存（2026-11-10 内存审计）。
    try {
      const size = (await stat(absolute)).size;
      if (size > MAX_IMAGE_READ_BYTES) {
        return {
          callId: call.id,
          ok: false,
          error: KernelTexts.get('viewImageTool.handle.error.6', {
            arg0: String(relative),
            arg1: String(size),
            arg2: String(MAX_IMAGE_READ_BYTES),
          }),
        };
      }
    } catch {
      // stat 失败（不存在/不可读）：交给 readFile 报原始错误，保持既有错误语义。
    }
    let bytes: Buffer;
    try {
      bytes = await readFile(absolute);
    } catch (error) {
      return {
        callId: call.id,
        ok: false,
        error: ViewImageTool.readError(relative, error),
      };
    }
    const info = ImageProbe.probe(bytes, extname(relative).toLowerCase());
    if (info === undefined) {
      return {
        callId: call.id,
        ok: false,
        error: KernelTexts.get('viewImageTool.handle.error.3', { arg0: String(relative) }),
      };
    }
    // 缩放通道（可选能力）：有缩放端口且成功 ⇒ 交付收敛后的图（resized 如实告知）；
    // 端口缺失 / 不认识该图 / 缩无可缩仍超预算 ⇒ undefined ⇒ 走历史行为（超限拒绝）。
    const outcome =
      this.resizer === undefined
        ? undefined
        : await this.resizer.resize({
            bytes,
            mediaType: info.mediaType,
            maxDimension: MAX_LONG_EDGE,
            maxBytes: MAX_IMAGE_BYTES,
          });
    if (outcome === undefined) {
      if (bytes.byteLength > MAX_IMAGE_BYTES) {
        return {
          callId: call.id,
          ok: false,
          error:
            KernelTexts.get('viewImageTool.handle.error.4', { arg0: String(relative), arg1: String(bytes.byteLength), arg2: String(MAX_IMAGE_BYTES) }) +
            KernelTexts.get('viewImageTool.handle.error.5'),
        };
      }
      return ViewImageTool.deliver(call, relative, info.mediaType, info.width, info.height, bytes);
    }
    return ViewImageTool.deliver(
      call,
      relative,
      outcome.mediaType,
      outcome.width,
      outcome.height,
      outcome.bytes,
      outcome.resized
        ? ViewImageTool.shrinkNote(info.width, info.height, bytes.byteLength, outcome)
        : undefined,
    );
  }

  /**
   * 构造成功交付结果（元数据输出 + 附件通道）。
   *
   * @param call 工具调用（提供 callId）。
   * @param relative 图片相对路径。
   * @param mediaType 交付 MIME 类型。
   * @param width 交付宽度（未知为 undefined）。
   * @param height 交付高度（未知为 undefined）。
   * @param bytes 交付字节。
   * @param shrinkNote 缩放说明（未缩放为 undefined）。
   * @returns 成功工具结果。
   */
  private static deliver(
    call: ToolCall,
    relative: string,
    mediaType: string,
    width: number | undefined,
    height: number | undefined,
    bytes: Buffer,
    shrinkNote?: string | undefined,
  ): ToolResult {
    return {
      callId: call.id,
      ok: true,
      output:
        ViewImageTool.describe(relative, mediaType, width, height, bytes.byteLength) +
        (shrinkNote ?? ''),
      files: [
        {
          name: relative.split(/[\\/]/).pop() ?? relative,
          mediaType,
          data: bytes.toString('base64'),
        } satisfies FileAttachment,
      ],
    };
  }

  /**
   * 组织缩放说明（让模型知道「看到的不是原图分辨率 / 体积」）。
   *
   * @param originalWidth 原始宽度（未知为 undefined）。
   * @param originalHeight 原始高度（未知为 undefined）。
   * @param originalBytes 原始字节数。
   * @param outcome 缩放结果。
   * @returns 说明文本（以句号结尾，直接拼接在元数据说明之后）。
   */
  private static shrinkNote(
    originalWidth: number | undefined,
    originalHeight: number | undefined,
    originalBytes: number,
    outcome: ImageResizeOutcome,
  ): string {
    const original =
      originalWidth === undefined || originalHeight === undefined
        ? KernelTexts.get('viewImageTool.original.text.1', { arg0: String(originalBytes) })
        : KernelTexts.get('viewImageTool.original.text.2', { arg0: String(originalWidth), arg1: String(originalHeight), arg2: String(originalBytes) });
    return (
      KernelTexts.get('viewImageTool.shrinkNote.result.1', { arg0: String(original), arg1: String(outcome.width) }) +
      KernelTexts.get('viewImageTool.shrinkNote.result.2', { arg0: String(outcome.height), arg1: String(outcome.bytes.byteLength) }) +
      KernelTexts.get('viewImageTool.shrinkNote.result.3', { arg0: String(outcome.mediaType) })
    );
  }

  /**
   * 组织元数据说明（并明说"能否看见取决于模型"）。
   *
   * @param relative 图片相对路径。
   * @param mediaType MIME 类型。
   * @param width 宽度（未知为 undefined）。
   * @param height 高度（未知为 undefined）。
   * @param bytes 字节数。
   * @returns 可读说明文本。
   */
  private static describe(
    relative: string,
    mediaType: string,
    width: number | undefined,
    height: number | undefined,
    bytes: number,
  ): string {
    const size =
      width === undefined || height === undefined
        ? KernelTexts.get('viewImageTool.size.text.1')
        : `${String(width)}×${String(height)}`;
    return (
      KernelTexts.get('viewImageTool.describe.result.1', { arg0: String(relative), arg1: String(mediaType), arg2: String(size), arg3: String(bytes) }) +
      KernelTexts.get('viewImageTool.describe.result.2')
    );
  }

  /**
   * 把读取错误转成对模型可行动的人话。
   *
   * @param relative 目标相对路径。
   * @param error 抛出的任意值。
   * @returns 错误文案。
   */
  private static readError(relative: string, error: unknown): string {
    const detail = ErrorMessage.of(error);
    if (/ENOENT|no such file/i.test(detail)) {
      return KernelTexts.get('viewImageTool.readError.result.1', { arg0: String(relative) });
    }
    return detail;
  }
}
