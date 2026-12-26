import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Vite 动态导入与 Windows where.exe 需要 ASCII 路径。优先使用测试进程独立的临时目录。 */
export class AsciiTempDirectory {
  public create(prefix: string): string {
    const temp = tmpdir();
    // 系统临时路径包含非 ASCII 用户名时保留原测试使用的兼容路径。
    const base = /^[\x20-\x7e]+$/u.test(temp) ? temp : join(process.cwd(), '.tmp');
    mkdirSync(base, { recursive: true });
    return mkdtempSync(join(base, prefix));
  }
}
