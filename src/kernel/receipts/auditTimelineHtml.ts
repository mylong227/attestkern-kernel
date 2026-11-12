/**
 * 审计时间线 HTML 生成器（M58）：把已签名审计包渲染为**自包含离线 HTML 时间线**。
 *
 * ## 定位
 *
 * `exportAuditBundle` 交付的是机器可复核 JSON（`AuditBundles.verify` 的输入）；
 * 本类是同一事实的**人读视图**——审计员离线双击即可看事件流与回执绑定，不需要起服务
 * （内核不做体验层：静态报告文件是审计交付物，与 audit pack 同类，不是交互 UI）。
 *
 * ## 三条安全纪律
 *
 * 1. **零脚本**：输出不含任何脚本标签字面（正文转义之外，生成器自身也不产出——锚点机检对生成器全文查脚本标签字面，注释亦不豁免）；
 * 2. **全转义**：事件 payload/摘要/会话 id 等一切动态文本经 `escapeHtml`——
 *    事件正文来自模型/工具输出（不可信），HTML 注入面必须为零；
 * 3. **无外链**：`<style>` 内联，不引用任何外部资源（离线可读 + 无资源加载面）。
 */
import type { ActionReceipt } from '../../contracts/ports/receipts/actionReceipt.ts';
import type { SignedAuditBundle } from '../../contracts/ports/receipts/auditBundle.ts';
import type { SessionEvent } from '../../contracts/ports/runtime/event.ts';
import { KernelTexts } from '../util/kernelTexts.ts';

/** 事件行的摘要截断上限（时间线是索引不是全文；全文在 JSON 包里）。 */
const SUMMARY_MAX_CHARS = 160;

export class AuditTimelineHtml {
  private constructor() {}

  /**
   * 渲染自包含 HTML 时间线。
   * @param signed 已签名审计包（与交付 JSON 同源——本方法不复制事实，只改视图）。
   * @returns 完整 HTML 文档字符串（UTF-8；含内联样式，无脚本、无外链）。
   */
  public static generate(signed: SignedAuditBundle): string {
    const bundle = signed.bundle;
    const sessionBlocks = bundle.sessions
      .map((session) => AuditTimelineHtml.sessionBlock(session.sessionId, session.events, session.receipts))
      .join('\n');
    return [
      '<!DOCTYPE html>',
      '<html lang="zh">',
      '<head>',
      '<meta charset="utf-8">',
      `<title>${AuditTimelineHtml.escapeHtml(KernelTexts.get('auditTimeline.title', { arg0: bundle.exportedAt }))}</title>`,
      '<style>',
      'body{font-family:ui-monospace,Consolas,monospace;margin:2rem;color:#111;background:#fafafa;}',
      'h1{font-size:1.2rem;}h2{font-size:1rem;border-bottom:1px solid #ccc;padding-bottom:.3rem;margin-top:2rem;}',
      '.event{margin:.35rem 0;padding:.3rem .6rem;border-left:3px solid #888;background:#fff;}',
      `.event[data-kind="tool_call"]{border-left-color:#b58900;}`,
      `.event[data-kind="tool_result"]{border-left-color:#268bd2;}`,
      '.meta{color:#666;font-size:.8rem;}',
      '.receipt{color:#2aa198;font-size:.8rem;}',
      '</style>',
      '</head>',
      '<body>',
      `<h1>${AuditTimelineHtml.escapeHtml(KernelTexts.get('auditTimeline.title', { arg0: bundle.exportedAt }))}</h1>`,
      `<p class="meta">${AuditTimelineHtml.escapeHtml(KernelTexts.get('auditTimeline.meta', {
        arg0: String(signed.signature.alg),
        arg1: String(signed.signature.kid),
        arg2: String(bundle.sessions.length),
        arg3: String(bundle.receipts?.length ?? 0),
      }))}</p>`,
      sessionBlocks,
      '</body>',
      '</html>',
    ].join('\n');
  }

  /** 单会话块：证书绑定摘要 + 事件行 + 回执绑定标记。 */
  private static sessionBlock(
    sessionId: string,
    events: readonly SessionEvent[],
    receipts: readonly ActionReceipt[] | undefined,
  ): string {
    const receiptBySeq = new Map<number, ActionReceipt>();
    for (const receipt of receipts ?? []) {
      receiptBySeq.set(receipt.payload.seq, receipt);
    }
    const lines = events.map((event) => AuditTimelineHtml.eventLine(event, receiptBySeq.get(event.seq ?? -1)));
    return [
      `<h2>${AuditTimelineHtml.escapeHtml(KernelTexts.get('auditTimeline.session', { arg0: sessionId }))}</h2>`,
      ...lines,
    ].join('\n');
  }

  /** 单事件行：seq/type/时间戳/摘要 + 回执绑定标记（有锚定回执的事件如实标注）。 */
  private static eventLine(event: SessionEvent, receipt: ActionReceipt | undefined): string {
    const summary = AuditTimelineHtml.summaryOf(event);
    const receiptMark =
      receipt === undefined
        ? ''
        : ` <span class="receipt">${AuditTimelineHtml.escapeHtml(
            receipt.signature === null
              ? KernelTexts.get('auditTimeline.receipt.unsigned', { arg0: String(receipt.payload.seq) })
              : KernelTexts.get('auditTimeline.receipt.signed', {
                  arg0: String(receipt.payload.seq),
                  arg1: String(receipt.signature.alg),
                }),
          )}</span>`;
    return [
      `<div class="event" data-kind="${AuditTimelineHtml.escapeHtml(event.type)}">`,
      `<span class="meta">#${String(event.seq ?? '—')} ${AuditTimelineHtml.escapeHtml(event.timestamp)} ${AuditTimelineHtml.escapeHtml(event.type)}</span><br>`,
      `${AuditTimelineHtml.escapeHtml(summary)}${receiptMark}`,
      '</div>',
    ].join('\n');
  }

  /** 事件摘要（按类型取关键字段；未知形状退化为 JSON 截断——不臆造内容）。 */
  private static summaryOf(event: SessionEvent): string {
    const payload = event.payload;
    if (typeof payload === 'string') {
      return AuditTimelineHtml.truncate(payload);
    }
    if (typeof payload !== 'object' || payload === null) {
      return AuditTimelineHtml.truncate(String(payload));
    }
    const record = payload as Record<string, unknown>;
    if (event.type === 'tool_call' || event.type === 'tool_result') {
      const name = typeof record['name'] === 'string' ? (record['name'] as string) : '';
      const target = typeof record['target'] === 'string' ? (record['target'] as string) : '';
      const ok = typeof record['ok'] === 'boolean' ? String(record['ok']) : '';
      const parts = [name, target, ok === '' ? undefined : `ok=${ok}`].filter((part) => part !== undefined);
      const joined = parts.join(' ');
      if (joined !== '') return AuditTimelineHtml.truncate(joined);
    }
    if (event.type === 'user' || event.type === 'assistant') {
      const text = typeof record['text'] === 'string' ? (record['text'] as string) : undefined;
      if (text !== undefined) return AuditTimelineHtml.truncate(text);
    }
    try {
      return AuditTimelineHtml.truncate(JSON.stringify(payload));
    } catch {
      return AuditTimelineHtml.truncate(KernelTexts.get('auditTimeline.unserializable'));
    }
  }

  /** 摘要截断（单行化 + 上限；超限以 … 标记——不静默假装完整）。 */
  private static truncate(text: string): string {
    const single = text.replace(/\s+/gu, ' ').trim();
    return single.length > SUMMARY_MAX_CHARS ? `${single.slice(0, SUMMARY_MAX_CHARS)}…` : single;
  }

  /** HTML 转义（& < > " '——防注入的最小完备集）。 */
  private static escapeHtml(text: string): string {
    return text
      .replace(/&/gu, '&amp;')
      .replace(/</gu, '&lt;')
      .replace(/>/gu, '&gt;')
      .replace(/"/gu, '&quot;')
      .replace(/'/gu, '&#39;');
  }
}
