#!/usr/bin/env node
/**
 * 默认路径外文件审计（`npm run offpath:check`）。
 *
 * 口径：以 `src/index.ts` 单根计算“索引不可达”，再按 `defaults/offpath-policy.json`
 * 对每个不可达文件做**显式分类**（可选适配器 / 离线评测 / 协议服务器 / 类型契约 / 公开入口…）。
 * 未命中任何 prefix/file 的文件 = 新代码漂到了默认路径之外且没有登记理由，门禁红。
 *
 * 这不是“删除可选栈”的工具：可选栈是产品能力，必须保留；本门禁只保证每个
 * 默认路径外文件都有归属和理由，避免“写了但默认永不触达、也没人知道为什么”。
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ReachabilityAudit } from './reachability.ts';

/** 策略条目：目录前缀或精确文件。 */
interface OffPathRule {
  readonly prefix?: string;
  readonly file?: string;
  readonly reason: string;
}

/** 策略形状。 */
interface OffPathPolicy {
  readonly version: number;
  readonly allowed: readonly OffPathRule[];
}

/** 默认路径外审计。 */
class OffPathCheck {
  /** 策略文件（相对仓库根）。 */
  private static readonly POLICY_PATH = join('defaults', 'offpath-policy.json');

  private constructor() {}

  /**
   * 读取并校验策略。
   *
   * @param root 仓库根。
   * @returns 策略。
   */
  private static readPolicy(root: string): OffPathPolicy {
    const path = join(root, OffPathCheck.POLICY_PATH);
    if (!existsSync(path)) throw new Error(`缺少 ${OffPathCheck.POLICY_PATH}`);
    const raw: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (typeof raw !== 'object' || raw === null) throw new Error('offpath-policy 必须是对象');
    const record = raw as Record<string, unknown>;
    if (!Array.isArray(record['allowed'])) throw new Error('offpath-policy 缺少 allowed 数组');
    const allowed: OffPathRule[] = [];
    for (const entry of record['allowed']) {
      if (typeof entry !== 'object' || entry === null) throw new Error('offpath-policy 条目必须是对象');
      const item = entry as Record<string, unknown>;
      if (typeof item['reason'] !== 'string' || item['reason'] === '') {
        throw new Error('offpath-policy 条目必须带非空 reason');
      }
      if (typeof item['prefix'] === 'string') {
        allowed.push({ prefix: item['prefix'], reason: item['reason'] });
        continue;
      }
      if (typeof item['file'] === 'string') {
        allowed.push({ file: item['file'], reason: item['reason'] });
        continue;
      }
      throw new Error('offpath-policy 条目必须且只能有 prefix 或 file');
    }
    return {
      version: typeof record['version'] === 'number' ? record['version'] : 1,
      allowed,
    };
  }

  /**
   * 匹配分类规则。
   *
   * @param path 相对路径（正斜杠）。
   * @param policy 策略。
   * @returns 命中的规则；未命中 undefined。
   */
  private static ruleOf(path: string, policy: OffPathPolicy): OffPathRule | undefined {
    return policy.allowed.find((rule) =>
      rule.file !== undefined
        ? rule.file === path
        : path === rule.prefix ||
          path.startsWith(`${String(rule.prefix).replace(/\/+$/u, '')}/`),
    );
  }

  /**
   * CLI 入口。
   *
   * @param argv 参数（可选仓库根）。
   * @returns 退出码。
   */
  public static run(argv: readonly string[]): number {
    const positional = argv.find((argument) => !argument.startsWith('--'));
    const root = resolve(positional ?? '.');
    try {
      const policy = OffPathCheck.readPolicy(root);
      const report = ReachabilityAudit.build(root);
      const violations: string[] = [];
      const counts = new Map<string, { files: number; lines: number }>();
      const used = new Set<OffPathRule>();
      for (const item of report.unreachableTop) {
        const rule = OffPathCheck.ruleOf(item.path, policy);
        if (rule === undefined) {
          violations.push(`${item.path}（${String(item.lines)} 行）`);
          continue;
        }
        used.add(rule);
        const bucket = counts.get(rule.reason) ?? { files: 0, lines: 0 };
        bucket.files += 1;
        bucket.lines += item.lines;
        counts.set(rule.reason, bucket);
      }
      // 陈旧条目：登记了却一个文件都没分到（代码已接回主路径 / 前缀拼错）——必须清掉，
      // 否则策略表会随年份膨胀，掩盖真正的新漂移。
      const stale = policy.allowed.filter((rule) => !used.has(rule));
      if (stale.length > 0) {
        console.error(`[offpath:check] 失败 —— ${String(stale.length)} 条策略条目已陈旧（0 个文件命中）：`);
        for (const rule of stale) {
          console.error(`  - ${rule.file ?? rule.prefix}（${rule.reason}）`);
        }
        console.error(`  处置：删除这些条目，或修正 prefix（前缀只在路径段边界匹配）。`);
        return 1;
      }
      if (violations.length > 0) {
        console.error(`[offpath:check] 失败 —— ${String(violations.length)} 个默认路径外文件未分类：`);
        for (const violation of violations) console.error(`  - ${violation}`);
        console.error(`  处置：在 ${OffPathCheck.POLICY_PATH} 登记 prefix/file + reason，或把文件接回默认入口。`);
        return 1;
      }
      console.log(
        `[offpath:check] OK —— ${String(report.unreachableFiles)} 个索引不可达文件全部有显式分类` +
          `（${String(report.unreachableLines)} 行；${String(counts.size)} 类）`,
      );
      for (const [reason, count] of counts) {
        console.log(`  - ${reason}：${String(count.files)} 文件 / ${String(count.lines)} 行`);
      }
      return 0;
    } catch (error) {
      console.error(`[offpath:check] 失败：${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }
  }
}

if (process.argv[1] !== undefined) {
  const entry = resolve(process.argv[1]);
  const self = resolve(fileURLToPath(import.meta.url));
  if (entry.toLowerCase() === self.toLowerCase()) {
    process.exit(OffPathCheck.run(process.argv.slice(2)));
  }
}
