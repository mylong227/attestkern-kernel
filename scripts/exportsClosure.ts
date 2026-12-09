#!/usr/bin/env node
/** 校验本包导出闭包；构建与 prepack 共用，不读取其他项目。 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export class ExportsClosure {
  private constructor() {}

  /** 校验导出映射中的通配与缺失 dist 目标。 */
  public static verify(root: string, exportsMap: Record<string, unknown>) {
    const keys = Object.keys(exportsMap ?? {});
    const wildcards = keys.filter((key) => key.includes('*'));
    const missingTargets = [];
    let explicit = 0;
    for (const [key, value] of Object.entries((exportsMap ?? {}) as Record<string, string | { default?: string }>)) {
      if (key.includes('*')) continue;
      const target = typeof value === 'string' ? value : value?.default;
      if (typeof target !== 'string' || !target.startsWith('./dist/')) continue;
      explicit += 1;
      if (!existsSync(join(root, target.slice(2)))) {
        missingTargets.push({ key, target });
      }
    }
    return { wildcards, explicit, missing: missingTargets.length, missingTargets };
  }

  /** 校验当前包导出，返回进程退出码。 */
  public static run(): number {
    const root = resolve(process.cwd());
    const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    const result = ExportsClosure.verify(root, pkg.exports);
    for (const miss of result.missingTargets) console.error(`缺失 dist 产物：${miss.key} -> ${miss.target}`);
    const ok = result.wildcards.length === 0 && result.missing === 0;
    console.log(ok ? '[exports] 校验通过（显式闭包）' : '[exports] 校验失败（存在通配或缺失条目）');
    return ok ? 0 : 1;
  }

  /** 判断是否由 CLI 直接执行。 */
  public static isMain(): boolean {
    if (process.argv[1] === undefined) return false;
    return resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
  }
}

if (ExportsClosure.isMain()) process.exit(ExportsClosure.run());
