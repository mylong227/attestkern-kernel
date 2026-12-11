#!/usr/bin/env node
/**
 * 跨会话记忆真实运行评测（PLAN-2026-11-M R8）——`npm run eval:longmem`。
 *
 * 与 `longMemEval.ts`（离线代理口径库）的关系：本入口走**真实适配器全链**——
 * 会话 1 用 `FileLongTermMemory` 写入事实并落盘，**新进程实例**（会话 2，同存储路径）
 * 从磁盘重新装载后按问题召回，用 `LongMemEval.score` 出 recall@k / MRR。
 * 两条真实断言：① 事实跨会话（跨实例）存活；② 召回在 k 内命中答案文本。
 * 零凭据、确定性、可进 CI（无模型费用——不生成文本，只测检索层）。
 *
 * 用法：
 *   node scripts/eval/longMemRun.ts [--k 5] [--assert 0.8] [--out <path>] [--json]
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import type { MemoryFact } from '../../src/contracts/ports/memory/longTermMemory/memoryFact.ts';

/** 内核类带参数属性（Node 剥类型跑不了），按仓内惯例动态加载 dist 产物。 */
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const importDist = async <T>(relativePath: string): Promise<T> => {
  const base = REPO_ROOT.replace(/\\/g, '/');
  const url = new URL(`file:///${base}/dist/${relativePath}`);
  try {
    return (await import(url.href)) as T;
  } catch (error) {
    const code = (error as { code?: string }).code;
    throw new Error(`无法加载 dist/${relativePath}（${code ?? String(error)}）。先执行 npm run build。`);
  }
};

/** dist `FileLongTermMemory` 的最小调用面（写入 / 计数 / 召回）。 */
interface FileLongTermMemorySurface {
  /** 已装载事实数。 */
  readonly count: number;
  /** 写入一条事实。 */
  remember(fact: MemoryFact): void;
  /** 按查询召回 top-k。 */
  recall(query: string, topK: number): readonly MemoryFact[];
}

/** 召回结果的评分视图（`LongMemEval.score` 只读文本与信任标注）。 */
interface LongMemRecallFact {
  /** 事实文本。 */
  readonly text: string;
  /** 信任标注。 */
  readonly trust?: string;
}

/** 单条用例（`LongMemEvalCase` 的最小同形面）。 */
interface LongMemCase {
  /** 用例 id。 */
  readonly id: string;
  /** 问题。 */
  readonly question: string;
  /** 期望答案。 */
  readonly answer: string;
  /** 事实池。 */
  readonly facts: readonly unknown[];
}

/** 单条用例评分结果。 */
interface LongMemCaseResult {
  /** 用例 id。 */
  readonly id: string;
  /** 是否命中。 */
  readonly hit: boolean;
  /** 命中名次（未命中为 null）。 */
  readonly rank: number | null;
  /** 召回文本。 */
  readonly retrieved: readonly string[];
}

/** 评分报告（`LongMemEvalReport` 的最小同形面）。 */
interface LongMemReport {
  /** 用例数。 */
  readonly cases: number;
  /** 命中数。 */
  readonly hits: number;
  /** recall@k。 */
  readonly recallAtK: number;
  /** MRR。 */
  readonly mrr: number;
  /** 逐用例结果。 */
  readonly results: readonly LongMemCaseResult[];
}

/** dist `LongMemEval` 的最小调用面（脚本只用 pull 式评分）。 */
interface LongMemEvalSurface {
  /** 评一组 case。 */
  score(
    cases: readonly LongMemCase[],
    recall: (query: string, k: number) => readonly LongMemRecallFact[] | Promise<readonly LongMemRecallFact[]>,
    k: number,
  ): Promise<LongMemReport>;
}

/** 用例池：会话 1 注入的事实与（会话 2 提出的）问题。答案文本必须逐字出现在事实里。 */
const CASES: readonly { readonly id: string; readonly fact: string; readonly question: string; readonly answer: string }[] = [
  { id: 'user-pref', fact: '用户偏好默认用 TypeScript 严格模式写新模块', question: '新模块用什么语言与模式？', answer: 'TypeScript 严格模式' },
  { id: 'port-conf', fact: '开发服务器固定监听端口 8787', question: '开发服务器用哪个端口？', answer: '8787' },
  { id: 'db-choice', fact: '项目存储层选型定为 SQLite（node:sqlite）不引第三方 ORM', question: '存储层选了什么数据库？', answer: 'SQLite' },
  { id: 'deploy-window', fact: '生产发布窗口固定在每周二上午 10 点', question: '生产发布在什么时间？', answer: '每周二上午 10 点' },
  { id: 'code-style', fact: '提交信息一律中文且遵循 conventional commits', question: '提交信息有什么规范？', answer: '中文' },
  { id: 'pitfall-sqlite', fact: '踩过的坑：node:sqlite 在并发写时会抛 SQLITE_BUSY，必须串行化写入', question: 'SQLite 并发写会遇到什么问题？', answer: 'SQLITE_BUSY' },
  { id: 'secret-rule', fact: '密钥一律走环境变量注入，仓库里不落任何真实凭据', question: '密钥怎么管理？', answer: '环境变量' },
  { id: 'api-prefix', fact: '对外 API 统一前缀 /api/v2，旧 /api/v1 已冻结只读', question: '对外 API 前缀是什么？', answer: '/api/v2' },
  { id: 'review-flow', fact: '代码合入前必须经过两轮审查：机检门禁 + 人工复核', question: '代码合入前要过几道审查？', answer: '两轮审查' },
  { id: 'bench-baseline', fact: '性能基线锚点：主循环每步耗时参考值 7.7ms（150 步档）', question: '主循环每步的性能参考值是多少？', answer: '7.7ms' },
];

class LongMemRun {
  /** 纯静态类：禁止实例化。 */
  private constructor() {}

  /** 组一个确定性用例池（事实/问题/答案三元组 → LongMemEvalCase）。 */
  private static cases(): readonly { readonly id: string; readonly question: string; readonly answer: string; readonly facts: readonly [] }[] {
    return CASES.map((entry) => ({
      id: entry.id,
      question: entry.question,
      answer: entry.answer,
      facts: [],
    }));
  }

  public static async main(argv: readonly string[]): Promise<number> {
    const valueOf = (flag: string): string | undefined => {
      const index = argv.indexOf(flag);
      return index >= 0 ? argv[index + 1] : undefined;
    };
    const k = Number(valueOf('--k') ?? '5');
    const assertThreshold = valueOf('--assert') === undefined ? undefined : Number(valueOf('--assert'));
    const outPath = valueOf('--out') === undefined ? undefined : resolve(valueOf('--out') ?? '');
    const json = argv.includes('--json');
    if (!Number.isInteger(k) || k <= 0) {
      console.error('[longmem] --k 需要正整数');
      return 2;
    }
    const { FileLongTermMemory } = await importDist<{
      readonly FileLongTermMemory: new (storePath: string) => FileLongTermMemorySurface;
    }>('kernel/adapters/memory/fileLongTermMemory.js');
    const { LongMemEval } = await importDist<{ readonly LongMemEval: LongMemEvalSurface }>(
      'kernel/eval/longMemEval.js',
    );
    const root = mkdtempSync(join(tmpdir(), 'attestkern-longmem-'));
    try {
      const storePath = join(root, 'ltm.jsonl');
      // 会话 1：写入事实（sessionId 区分来源会话）。
      const session1 = new FileLongTermMemory(storePath);
      const createdAt = new Date().toISOString();
      CASES.forEach((entry, index) => {
        const fact: MemoryFact = {
          id: `case-${entry.id}`,
          text: entry.fact,
          importance: 3,
          createdAt,
          sessionId: 'session-1',
          source: 'tool',
        };
        session1.remember(fact);
        void index;
      });
      // 会话 2：**全新实例**从磁盘装载——跨会话持久化是本次评测的被测对象本身。
      const session2 = new FileLongTermMemory(storePath);
      if (session2.count !== CASES.length) {
        console.error(`[longmem] 跨会话装载缺失：期望 ${String(CASES.length)} 条，实读 ${String(session2.count)} 条`);
        return 1;
      }
      const recall = (query: string, topK: number): readonly LongMemRecallFact[] =>
        session2.recall(query, topK).map((fact) => ({ text: fact.text, trust: fact.trust }));
      const report = await LongMemEval.score(LongMemRun.cases(), recall, k);
      if (json) {
        console.log(JSON.stringify(report, null, 2));
      } else {
        console.log(`跨会话记忆召回（${String(report.cases)} 用例 / k=${String(k)} / 装载 ${String(session2.count)} 条）`);
        console.log(`recall@k=${report.recallAtK.toFixed(3)}  MRR=${report.mrr.toFixed(3)}  hits=${String(report.hits)}`);
        for (const item of report.results) {
          console.log(`- ${item.id}: ${item.hit ? 'HIT' : 'MISS'}（rank=${String(item.rank ?? '-')}）`);
        }
      }
      if (outPath !== undefined) {
        writeFileSync(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
        console.log(`报告已落盘：${outPath}`);
      }
      if (assertThreshold !== undefined && report.recallAtK < assertThreshold) {
        console.error(`[longmem] recall@k=${report.recallAtK.toFixed(3)} 低于断言阈值 ${String(assertThreshold)}`);
        return 1;
      }
      return 0;
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  public static isMain(): boolean {
    if (process.argv[1] === undefined) return false;
    const entry = resolve(process.argv[1]);
    const self = resolve(fileURLToPath(import.meta.url));
    return entry.toLowerCase() === self.toLowerCase();
  }
}

if (LongMemRun.isMain()) {
  process.exitCode = await LongMemRun.main(process.argv.slice(2));
}
