#!/usr/bin/env node
/**
 * attestkern.json 扁平 → 嵌套 schema 迁移（`npm run config:migrate`）。
 *
 * 用法：
 *   node scripts/migrateConfig.ts [path] [--dry-run]
 *
 * 缺省迁移用户级 `<ATTESTKERN_HOME>/attestkern.json`；写前自动备份
 * `<path>.bak-before-nested-<timestamp>`。嵌套文件保持不变（幂等）。
 */
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ConfigFileCodec } from '../src/kernel/config/configFileCodec.ts';
import { AttestHome } from '../src/kernel/util/attestHome.ts';

/** 迁移器。 */
class ConfigMigrator {
  private constructor() {}

  /**
   * 执行迁移。
   *
   * @param argv 参数（路径 / --dry-run）。
   * @returns 退出码。
   */
  public static run(argv: readonly string[]): number {
    const dryRun = argv.includes('--dry-run');
    const positional = argv.find((argument) => !argument.startsWith('--'));
    const path = positional ?? join(AttestHome.dir(), 'attestkern.json');
    if (!existsSync(path)) {
      console.log(`[config:migrate] SKIP —— 文件不存在：${path}`);
      return 0;
    }
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    const flat = ConfigFileCodec.flatten(raw, path);
    const nested = ConfigFileCodec.nest(flat);
    if (JSON.stringify(raw) === JSON.stringify(nested)) {
      console.log(`[config:migrate] OK —— 已是嵌套 schema：${path}`);
      return 0;
    }
    if (dryRun) {
      console.log(`[config:migrate] DRY-RUN —— 将迁移 ${Object.keys(raw).length} 个顶层键为 ${Object.keys(nested).length} 个段`);
      return 0;
    }
    const backup = `${path}.bak-before-nested-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    copyFileSync(path, backup);
    writeFileSync(path, `${JSON.stringify(nested, null, 2)}\n`, 'utf8');
    console.log(`[config:migrate] OK —— 已迁移：${path}`);
    console.log(`  备份：${backup}`);
    console.log(`  顶层键 ${Object.keys(raw).length} → 语义段 ${Object.keys(nested).length}`);
    return 0;
  }
}

process.exit(ConfigMigrator.run(process.argv.slice(2)));
