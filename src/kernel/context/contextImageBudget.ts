import type { FileAttachment } from '../../contracts/ports/model/fileAttachment.ts';
import type { ModelMessage } from '../../contracts/ports/model/modelMessage.ts';
import { KernelTexts } from '../util/kernelTexts.ts';

/**
 * 图片附件预算（2026-10-19 引入，2026-10-21 从 `ContextAssembler` 拆出并改为按窗口自适应）。
 *
 * 工具附件会原样进入之后**每一次**请求：实测一个会话 7 张截图（合计 6.2 MiB base64）
 * 在 45 次模型调用里累计上传 82.4 MiB，且越到后面单次请求体越大。保留最近若干张即可；
 * 被省略的消息保留文件名，需要时用 `view_image` 重看。
 *
 * 2026-11-08 审计 P2：旧实现把 `files` 里**所有**附件都按图片计数、按图片预算丢弃——
 * 一个 800K 的 PDF 会因为「后来有更新的截图」被删掉，且文案还提示用 `view_image` 看它。
 * 现只对 image/* 媒体类型做预算与降级；非图片文件（PDF/文本/…) **永不省略**，也不占
 * 图片字节预算。省略文案按类型区分（图片用 view_image，非图片根本不省略）。
 *
 * 这是纯函数式预算：不改事件日志（存档仍完整），只改发给模型的那一份投影。
 */
export class ContextImageBudget {
  /** 最近图片附件的保留预算（base64 字符数；内存/传输硬上限）。 */
  public static readonly IMAGE_ATTACHMENT_BUDGET_CHARS = 700_000;

  /**
   * 单张图片的保守 token 估算（与压缩器的 `IMAGE_TOKEN_ESTIMATE` 同口径）。
   *
   * provider 对 1200×700 截图的视觉编码约 1.4k token；取 1600 留余量。
   */
  public static readonly IMAGE_TOKEN_ESTIMATE = 1_600;

  /** 图片可占上下文窗口的份额（保守 25%）。 */
  public static readonly IMAGE_WINDOW_SHARE = 0.25;

  /** 缺省窗口（未注入时按 128k，保持旧行为量级）。 */
  private static readonly DEFAULT_WINDOW_TOKENS = 128_000;

  /**
   * 只保留最近的**图片**附件，较早的图片降级为一行文字说明；非图片附件原样保留。
   * @param messages 已组装的消息序列（原地替换过期图片附件）。
   * @param windowTokens 模型上下文窗口（可选；缺省 128k）。图片张数预算按窗口 25% 计算，
   *   避免小窗口仍塞两张截图、大窗口又过于保守。
   * @returns 无返回值。
   */
  public static retainRecent(messages: ModelMessage[], windowTokens?: number): void {
    const window =
      windowTokens !== undefined && windowTokens > 0
        ? windowTokens
        : ContextImageBudget.DEFAULT_WINDOW_TOKENS;
    // 张数预算：窗口 25% / 每张 1600 token，至少 1 张（最新一张永远保留）。
    const maxImages = Math.max(
      1,
      Math.floor(
        (window * ContextImageBudget.IMAGE_WINDOW_SHARE) / ContextImageBudget.IMAGE_TOKEN_ESTIMATE,
      ),
    );
    let keptBytes = 0;
    let keptImages = 0;
    let seenImage = false;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const message = messages[i];
      if (message === undefined) continue;
      const files = message.files ?? [];
      const images = message.images ?? [];
      // 2026-11-08 审计 P2：只有 image/* 参与图片预算；非图片附件既不计数也不省略。
      const imageFiles = files.filter((file) => ContextImageBudget.isImage(file));
      const retainedFiles = files.filter((file) => !ContextImageBudget.isImage(file));
      const imageCount = images.length + imageFiles.length;
      if (imageCount === 0) continue;
      const bytes =
        images.reduce((sum, image) => sum + (image.data?.length ?? 0), 0) +
        imageFiles.reduce((sum, file) => sum + (file.data?.length ?? 0), 0);
      // 最新一份**图片**附件无条件保留：即便单张就超预算，也不能让模型看不到当前画面。
      if (
        !seenImage ||
        (keptBytes + bytes <= ContextImageBudget.IMAGE_ATTACHMENT_BUDGET_CHARS &&
          keptImages + imageCount <= maxImages)
      ) {
        seenImage = true;
        keptBytes += bytes;
        keptImages += imageCount;
        continue;
      }
      const names = imageFiles
        .map((file) => file.name)
        .filter((name) => name !== '')
        .join(KernelTexts.get('common.separator.ideographicComma'));
      const { files: _droppedFiles, images: _droppedImages, ...rest } = message;
      const keptFileNote =
        retainedFiles.length === 0 ? '' : KernelTexts.get('contextImageBudget.keptFileNote.text.1', { arg0: String(retainedFiles.length) });
      messages[i] = {
        ...rest,
        ...(retainedFiles.length === 0 ? {} : { files: retainedFiles }),
        content:
          KernelTexts.get('contextImageBudget.retainRecent.content.1', { arg0: String(message.content) }) +
          KernelTexts.get('contextImageBudget.retainRecent.content.2', { arg0: String(names === '' ? '' : KernelTexts.get('contextImageBudget.retainRecent.text.1', { arg0: String(names) })) }) +
          KernelTexts.get('contextImageBudget.retainRecent.content.1_2', { arg0: String(keptFileNote) }),
      };
    }
  }

  /**
   * 判断附件是否为图片（按 MIME 前缀，大小写不敏感）。
   * @param file 文件附件。
   * @returns 媒体类型以 `image/` 开头时为 true。
   */
  private static isImage(file: FileAttachment): boolean {
    return file.mediaType.toLowerCase().startsWith('image/');
  }
}
