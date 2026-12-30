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

  /** 从宿主保存的原计划独立计算范围，避免只信任报告的自报计数。 */
  public static planned(planId: string, checks: readonly {
    readonly directory: string; readonly command: string; readonly paths: readonly string[];
  }[]) {
    const paths = checks.flatMap(check => check.paths);
    const coverageId = this.paths(paths);
    const items = checks.map(check => ({
      directory: check.directory, commandId: this.digest(check.command), coverageId: this.paths(check.paths),
    }));
    return { paths, coverageId, checkSetId: this.checks(planId, coverageId, items) };
  }

  public static checks(planId: string, coverageId: string, checks: readonly {
    readonly directory: string; readonly commandId: string; readonly coverageId: string;
  }[]): string {
    const items = checks.map(item => JSON.stringify([item.directory, item.commandId, item.coverageId])).sort();
    return this.digest(JSON.stringify([planId, coverageId, items]));
  }
}
