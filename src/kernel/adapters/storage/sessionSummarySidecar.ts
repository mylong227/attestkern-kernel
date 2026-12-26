import { readFile } from 'node:fs/promises';
import { atomicFileWriter } from '../../util/api/fileAccess.ts';
import type { SessionSummary } from './sessionSummaryBuilder.ts';
import type { SummaryPayload } from './sessionSummarySidecar/summaryPayload.ts';
import type { StoredSessionSummary } from './sessionSummarySidecar/storedSessionSummary.ts';

const SUMMARY_VERSION = 1;

/**
 * JSONL 会话的可重建摘要。仅适用于追加写入，读取方须比对原文件字节数。
 * 同尺寸原地改写无法通过 size 识别，若引入该写法须同步升级格式版本。
 */
export class SessionSummarySidecar {
  public constructor(
    private readonly read: (path: string, encoding: 'utf8') => Promise<string> = readFile,
    private readonly write: (path: string, content: string) => Promise<void> = (path, content) => atomicFileWriter.write(path, content),
  ) {}

  public static sessionSummaryPath(jsonlFile: string): string {
    return `${jsonlFile}.summary.json`;
  }

  /** 缺文件、坏 JSON 或未知版本均交给调用方按原始事件重建。 */
  public async readSessionSummary(jsonlFile: string): Promise<StoredSessionSummary | undefined> {
    try {
      const text = await this.read(SessionSummarySidecar.sessionSummaryPath(jsonlFile), 'utf8');
      const parsed = SessionSummarySidecar.parsePayload(JSON.parse(text) as unknown);
      return parsed === undefined ? undefined : { size: parsed.size, summary: parsed.summary };
    } catch {
      return undefined;
    }
  }

  /** 原子替换失败返回 false，由存储适配器告警，原始事件仍可读取。 */
  public async writeSessionSummary(jsonlFile: string, size: number, summary: SessionSummary): Promise<boolean> {
    const payload: SummaryPayload = { version: SUMMARY_VERSION, size, summary };
    try {
      await this.write(SessionSummarySidecar.sessionSummaryPath(jsonlFile), `${JSON.stringify(payload)}\n`);
      return true;
    } catch {
      return false;
    }
  }

  private static parsePayload(value: unknown): SummaryPayload | undefined {
    if (value === null || typeof value !== 'object') return undefined;
    const raw = value as Record<string, unknown>;
    if (raw['version'] !== SUMMARY_VERSION) return undefined;
    const size = raw['size'];
    if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) return undefined;
    const summary = raw['summary'];
    if (summary === null || typeof summary !== 'object') return undefined;
    const s = summary as Record<string, unknown>;
    if (typeof s['mock'] !== 'boolean') return undefined;
    if (typeof s['label'] !== 'string') return undefined;
    if (typeof s['turns'] !== 'number' || !Number.isFinite(s['turns'])) return undefined;
    if (typeof s['updatedAt'] !== 'string') return undefined;
    if (typeof s['activeMs'] !== 'number' || !Number.isFinite(s['activeMs'])) return undefined;
    if (typeof s['idleGaps'] !== 'number' || !Number.isFinite(s['idleGaps'])) return undefined;
    if (s['workspace'] !== undefined && typeof s['workspace'] !== 'string') return undefined;
    if (s['model'] !== undefined && typeof s['model'] !== 'string') return undefined;
    return {
      version: SUMMARY_VERSION,
      size,
      summary: {
        ...(typeof s['workspace'] === 'string' ? { workspace: s['workspace'] } : {}),
        ...(typeof s['model'] === 'string' ? { model: s['model'] } : {}),
        mock: s['mock'],
        label: s['label'],
        turns: s['turns'],
        updatedAt: s['updatedAt'],
        activeMs: s['activeMs'],
        idleGaps: s['idleGaps'],
      },
    };
  }
}
