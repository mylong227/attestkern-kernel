import { createHash } from 'node:crypto';

/** 审查、检查计划和执行证据共用的确定性范围标识，不记录原始命令或路径。 */
export class VerificationScope {
  public static readonly MAX_PATHS = 128;

  public static digest(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }

  public static paths(paths: readonly string[]): string {
    return this.digest(JSON.stringify([...new Set(paths.map(path => path.replaceAll('\\', '/')))].sort()));
  }

  public static checks(planId: string, coverageId: string, checks: readonly {
    readonly directory: string; readonly commandId: string; readonly coverageId: string;
  }[]): string {
    const items = checks.map(item => JSON.stringify([item.directory, item.commandId, item.coverageId])).sort();
    return this.digest(JSON.stringify([planId, coverageId, items]));
  }
}
