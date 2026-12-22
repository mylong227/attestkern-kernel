import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * 会话 token 读取（与 `harnessAb.parseSession` 同一求和口径：仅累加模型 usage 事件）。
 */
export class LongTaskSessionUsage {
  private readonly files: Pick<typeof import('node:fs'), 'existsSync' | 'readFileSync'>;

  public constructor(files: LongTaskSessionUsage['files']) {
    this.files = files;
  }

  /**
   * 从 JSONL 文本累加 token（坏行跳过）。
   * @param text 会话 JSONL 全文。
   * @returns token 总量；无 usage 时为 0（不臆造估算）。
   */
  public tokensOfJsonl(text: string): number {
    let tokens = 0;
    for (const line of text.split('\n')) {
      if (line.trim() === '') continue;
      let event: unknown;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      const record = event as { type?: unknown; payload?: { usage?: { totalTokens?: unknown } } };
      if (record.type !== 'model') continue;
      const total = record.payload?.usage?.totalTokens;
      if (typeof total === 'number' && Number.isFinite(total)) tokens += total;
    }
    return tokens;
  }

  /**
   * 读一次会话存档的 token（缺失文件按 0，不报错）。
   * @param storeDir 会话存储目录。
   * @param sessionId 会话 id（undefined 时按 0）。
   * @returns token 总量。
   */
  public read(storeDir: string, sessionId: string | undefined): number {
    if (sessionId === undefined) return 0;
    const path = join(storeDir, `${sessionId}.jsonl`);
    if (!this.files.existsSync(path)) return 0;
    try {
      return this.tokensOfJsonl(this.files.readFileSync(path, 'utf8'));
    } catch {
      return 0;
    }
  }
}

export const longTaskSessionUsage = new LongTaskSessionUsage({ existsSync, readFileSync });
