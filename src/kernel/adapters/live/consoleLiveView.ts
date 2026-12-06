import type { Writable } from 'node:stream';
import type { ToolInputDelta } from '../../../contracts/ports/model/model.ts';
import type { ToolInputSink } from '../../../contracts/ports/tool/toolInputSink.ts';

/**
 * @beta
 * 控制台实时视图（#B3）：把工具参数增量实时刷到 stderr。
 *
 * - TTY 环境：用 `\r` 原地刷新同一行，呈现"参数逐字符增长"的渐进效果。
 * - 非 TTY（管道 / 重定向 / CI）：静默，避免把控制码刷进 stdout 或日志。
 *
 * 不写 stdout，以免破坏 stdout 可能的机器消费（如 JSON 输出 / 管道）。
 */
export class ConsoleLiveView implements ToolInputSink {
  /** 控制台视图在 live 通道内的标识名。 */
  public readonly name = 'console-live-view';
  private readonly states = new Map<string, { name: string; acc: string }>();
  /** 状态表上限（2026-11-07 审计 P2：原实现每个工具调用 id 都留一条，永不释放）。 */
  private static readonly MAX_STATES = 64;

  /** 清行转义序列（擦除整行并回车）。
   *
   * 原先借用 `compat/apps/tui/tuiRenderer.ts`（终端渲染属应用层）；内核只需要这两个
   * 纯 ANSI 片段，故就地内联，避免把 TUI 组件带进内核（见 `docs/BOUNDARY.md`）。
   * @beta 归属裁决（2026-11-03）：本组适配器保留内核、按 @beta 暴露；分组处置与迁移路径见 docs/BOUNDARY.md「适配器归属裁决」。
   */
  private static readonly CLEAR_LINE = '\x1b[2K\r';
  /** 工具参数预览的最大显示列数（CJK 计 2 宽）。 */
  private static readonly PROGRESS_MAX_COLUMNS = 64;

  public constructor(
    private readonly out: Writable = process.stderr,
    /** 文本流式输出通道（V2.1）：--stream-text 时为 stdout，否则 undefined（不流式）。 */
    private readonly textOut?: Writable,
  ) {}

  /**
   * 工具参数增量实时刷到 stderr（仅 TTY；非 TTY 静默）。
   *
   * @param delta 工具输入增量事件
   * @returns 无返回值。
   */
  public onToolInput(delta: ToolInputDelta): void {
    // 仅 TTY 实时刷新；非 TTY（管道／重定向／CI）静默，避免把控制码刷进 stdout 或日志。
    const tty = (this.out as { isTTY?: unknown }).isTTY === true;
    if (!tty) return;
    const key = JSON.stringify([delta.sessionId ?? '', delta.id ?? delta.name ?? 'default']);
    const prev = this.states.get(key) ?? { name: delta.name ?? 'tool', acc: '' };
    prev.name = delta.name ?? prev.name;
    prev.acc = delta.partialJson;
    // Map.set 对已存在 key 不改变插入序：先删再插，持续更新的调用才不会被先淘汰。
    this.states.delete(key);
    this.states.set(key, prev);
    // 遍历一遍键快照，按序删到上限为止；循环跑完整张键表，避免留下迭代器完成态这种不可达分支。
    for (const stale of [...this.states.keys()]) {
      if (this.states.size > ConsoleLiveView.MAX_STATES) {
        this.states.delete(stale);
      }
    }
    this.out.write(`${ConsoleLiveView.CLEAR_LINE}${ConsoleLiveView.renderToolInputProgress(prev.name, prev.acc)}`);
  }

  /**
   * 文本增量流式输出（V2.1）：仅当构造时注入了文本通道（--stream-text opt-in）才写。
   * 默认不流式——exec 末尾会统一打印 finalText，重复输出会污染机器消费的 stdout。
   * @param text 模型文本增量
   * @returns 无返回值。
   */
  public onTextDelta(text: string): void {
    this.textOut?.write(text);
  }

  public onStreamReset(sessionId: string, attempt: number): void {
    for (const key of this.states.keys()) if ((JSON.parse(key) as string[])[0] === sessionId) this.states.delete(key);
    if (this.textOut !== undefined) this.out.write(`\n[模型重试 ${attempt}：前一次流式输出作废]\n`);
  }

  /** 按终端宽度截断（近似：CJK 计 2 宽）。唯一调用方传入正的 `PROGRESS_MAX_COLUMNS`，
   * 故不再保留不可达的 `width <= 0` 守卫。 */
  private static truncateToWidth = (input: string, width: number): string => {
    // 公开静态工具方法的合法边界输入（width<=0）返回空串；生产唯一调用方传正数常量。
    if (width <= 0) return '';
    let columns = 0;
    let out = '';
    for (const ch of input) {
      const w = ch.charCodeAt(0) > 0x2e80 ? 2 : 1;
      if (columns + w > width) {
        out += '…';
        break;
      }
      out += ch;
      columns += w;
    }
    return out;
  };

  /** 渲染工具参数渐进行（#B3）。 */
  private static renderToolInputProgress = (name: string, json: string): string => {
    const preview = ConsoleLiveView.truncateToWidth(json, ConsoleLiveView.PROGRESS_MAX_COLUMNS);
    return `[36m[1m⚙[0m [36m调用 ${String(name)}[0m [2m参数: ${String(preview)}[0m`;
  };
}
