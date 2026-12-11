import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

/**
 * transcript 落盘（每次运行一个文件；报告里回传绝对路径）。
 */
export class LongTaskTranscripts {
  /** transcript 目录。 */
  public readonly dir: string;

  /**
   * @param dir 输出目录（不存在即创建）。
   */
  public constructor(dir: string) {
    this.dir = resolve(dir);
    mkdirSync(this.dir, { recursive: true });
  }

  /**
   * 写一份 transcript。
   * @param taskId 任务 id。
   * @param runIndex 第几次运行（0 基）。
   * @param content 文本内容（调用方负责脱敏：不要把 env 里的凭据写进来）。
   * @returns 文件绝对路径。
   */
  public write(taskId: string, runIndex: number, content: string): string {
    const path = join(this.dir, `${taskId}__run${String(runIndex + 1)}.log`);
    writeFileSync(path, content, 'utf8');
    return path;
  }
}
