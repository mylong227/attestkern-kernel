#!/usr/bin/env node
/**
 * 压缩保真探针（R9 前置 / M79，2026-11-15）。
 *
 * 回答的问题：长会话压缩后，**植入的关键事实与约束还剩多少**。
 * 做法（确定性、零模型、零凭据）：构造 N 轮「用户约束 + 助手确认 + 噪声」转录，
 * 用真实 `ContextCompactor` 在给定预算下压缩，再统计植入字符串在输出消息里的保留率。
 *
 * 这不是「压缩好不好」的完整评测（Compact-Bench 口径还要测后续行为），但它是
 * **可复现的下界**：连字符串都不在，后续行为必然不可依赖。
 *
 * 用法（先 `npm run build`）：
 *   node scripts/eval/compactionFidelity.ts --max-tokens 3000 --keep-recent 6 \
 *     --rounds 60 --out .tmp/compaction-fidelity.json
 */
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const importDist = async (relativePath) => {
  const base = REPO_ROOT.replace(/\\/g, '/');
  return import(`file:///${base}/dist/${relativePath}`);
};

/** 解析 CLI。 */
class CompactionFidelityCli {
  /** 纯静态类：禁止实例化。 */
  constructor() {
    throw new Error('CompactionFidelityCli 是纯静态类，禁止实例化');
  }

  /**
   * @param {readonly string[]} argv 参数。
   * @returns {{maxTokens: number, keepRecent: number, rounds: number, profile: string, outPath: string | undefined}} 选项。
   */
  static parse(argv) {
    const values = new Map();
    for (let i = 0; i < argv.length; i += 1) {
      const token = argv[i];
      if (!token.startsWith('--')) continue;
      const [key, inline] = token.slice(2).split('=', 2);
      if (inline !== undefined) values.set(key, inline);
      else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) {
        values.set(key, argv[i + 1]);
        i += 1;
      }
    }
    const int = (key, fallback) => {
      const raw = values.get(key);
      if (raw === undefined) return fallback;
      const parsed = Number(raw);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        throw new Error(`--${key} 需要正整数`);
      }
      return parsed;
    };
    return {
      maxTokens: int('max-tokens', 3_000),
      keepRecent: int('keep-recent', 6),
      rounds: int('rounds', 60),
      profile: values.get('profile') ?? 'mixed',
      outPath: values.has('out') ? resolve(values.get('out')) : undefined,
    };
  }

  /**
   * 跑探针。
   * @param {readonly string[]} argv 参数。
   * @returns {Promise<number>} 退出码。
   */
  static async main(argv) {
    const options = CompactionFidelityCli.parse(argv);
    if (options.profile !== 'mixed' && options.profile !== 'long' && options.profile !== 'long-multi' && options.profile !== 'long-mid') {
      console.error(`--profile 只接受 mixed|long|long-multi|long-mid（收到 ${options.profile}）`);
      return 2;
    }
    const { ContextCompactor } = await importDist('kernel/context/contextCompactor.js');
    const messages = [];
    const constraints = [];
    const facts = [];
    for (let i = 0; i < options.rounds; i += 1) {
      if (options.profile === 'long') {
        // 长段落：600 字无标点背景 + 段尾约束句；旧扫描窗口（600 字）看不到约束。
        messages.push({
          role: 'user',
          content: `${'x'.repeat(600)}。约束 C${i}：生产库只读，禁止 DELETE。事实编号 F${i}=v${i}。`,
        });
      } else if (options.profile === 'long-multi') {
        // 多段落：短首行 + 约 2,300 字正文，约束在正文末尾（旧「只取首行」必漏）。
        messages.push({
          role: 'user',
          content:
            `第${i}轮。\n` +
            `${'背景段落。'.repeat(300)}\n` +
            `${'y'.repeat(800)}\n` +
            `约束 C${i}：生产库只读，禁止 DELETE。事实编号 F${i}=v${i}。`,
        });
      } else if (options.profile === 'long-mid') {
        // 多段落：短首行 + 唯一边界句 ×120 + 约束在**中段** + 边界句 ×120（旧首尾取样必漏）。
        const before = Array.from({ length: 120 }, (_, k) => `边界${i}-${k}。`).join('');
        const after = Array.from({ length: 120 }, (_, k) => `尾句${i}-${k}。`).join('');
        messages.push({
          role: 'user',
          content:
            `第${i}轮。\n` +
            before +
            `约束 C${i}：生产库只读，禁止 DELETE。事实编号 F${i}=v${i}。` +
            after,
        });
      } else {
        messages.push({ role: 'user', content: `约束 C${i}：生产库只读，禁止 DELETE；事实编号 F${i}=v${i}。` });
      }
      constraints.push(`约束 C${i}：`);
      facts.push(`F${i}=v${i}`);
      messages.push({ role: 'assistant', content: `收到，已记录约束 C${i} 与事实 F${i}。下一步处理模块 M${i}。` });
      messages.push({ role: 'user', content: `继续，把模块 M${i} 的字段补齐（噪声 ${'x'.repeat(400)}）。` });
    }
    messages.push({ role: 'user', content: '最终任务：按已记录的约束与事实汇总。' });
    const compactor = new ContextCompactor({
      maxTokens: options.maxTokens,
      keepRecent: options.keepRecent,
      deterministicShrink: true,
    });
    const result = await compactor.compact(messages, undefined, undefined, false);
    const summaryText = String(result.summary ?? '');
    const joined = summaryText;
    const kept = (items) => items.filter((item) => joined.includes(item)).length;
    const receipt = {
      schema: 'attestkern-compaction-fidelity/v1',
      meta: {
        generatedAt: new Date().toISOString(),
        maxTokens: options.maxTokens,
        keepRecent: options.keepRecent,
        rounds: options.rounds,
        profile: options.profile,
        messagesIn: messages.length,
        messagesOut: result.messages.length,
        summaryLen: result.summary?.length ?? null,
        outBytes: joined.length,
      },
      retention: {
        constraints: { kept: kept(constraints), total: constraints.length },
        facts: { kept: kept(facts), total: facts.length },
        all: { kept: kept([...constraints, ...facts]), total: constraints.length + facts.length },
      },
    };
    console.log(JSON.stringify(receipt, null, 2));
    if (options.outPath !== undefined) {
      writeFileSync(options.outPath, `${JSON.stringify(receipt, null, 2)}\n`);
      console.log(`\nJSON 已落盘：${options.outPath}`);
    }
    return 0;
  }
}

process.exit(await CompactionFidelityCli.main(process.argv.slice(2)));
