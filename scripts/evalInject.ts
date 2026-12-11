#!/usr/bin/env node
/**
 * 检索质量对照自动化（M69）——R8 回填档（M73）。
 *
 * 同一确定性 case 池，改写/精排 on/off 四组跑批（baseline / +rewriter / +reranker / +both），
 * 输出 recall@k / MRR 对比表 + 机读 JSON。两种运行档：
 *
 *  - **mock（缺省）**：进程内确定性适配器（改写 = 原样回显；精排 = 字符 bigram 重叠判序），
 *    零网络、零凭据。数字只证明对照机制闭环，不代表真实模型质量——诚实边界。
 *  - **real**：`--provider deepseek|openai|anthropic|ollama` 从 `scripts/eval/models.json`
 *    解析端点/模型/凭据环境变量并构造真实 ModelPort；缺凭据即 fail-closed（问题码
 *    MODEL_API_KEY_MISSING），绝不回退 mock 冒充真实数字。
 *
 * 运行：
 *   `npm run eval:inject`                                      # mock 基线
 *   `npm run eval:inject -- --provider deepseek --out .tmp/eval-inject-deepseek.json`
 *   `npm run eval:inject -- --help`
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { ModelPortFactory, ModelSpecError } from './lib/modelPortFactory.ts';
import { ThrownError } from './lib/thrownError.ts';
import type { RealModelSpec } from './lib/modelPortFactory.ts';
import type { LongMemEvalCase } from '../dist/kernel/eval/longMemEval.js';
import type { ModelOutput, ModelPort, ModelRequest } from '../dist/contracts/ports/model/model.js';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIST_BASE = REPO_ROOT.replace(/\\/g, '/');

/** 动态加载 dist 产物（脚本在 `npm run build` 之后执行）。 */
const importDist = async (relativePath: string) => {
  const url = new URL(`file:///${DIST_BASE}/dist/${relativePath}`);
  try {
    return await import(url.href);
  } catch (error) {
    throw new Error(
      `无法加载 dist/${relativePath}（${ThrownError.codeOrMessageOf(error)}）。先执行 npm run build。`,
    );
  }
};

/** 调用计数装饰器：证明「改写/精排真的被调用」——质量数字之外的第二维机制证据。 */
class CountingModel {
  /** 被装饰的模型端口。 */
  private readonly inner: ModelPort;
  /** 生成调用计数。 */
  public calls: number;

  /**
   * @param inner 被装饰的模型端口。
   */
  public constructor(inner: ModelPort) {
    this.inner = inner;
    this.calls = 0;
  }

  /** 适配器名（与端口契约同形）。 */
  public get name(): string {
    return this.inner.name;
  }

  /**
   * 转发一次生成并计数。
   * @param request 模型请求。
   * @returns 底层输出。
   */
  public async generate(request: ModelRequest): Promise<ModelOutput> {
    this.calls += 1;
    return this.inner.generate(request);
  }
}

/** 确定性 mock 模型：改写恒等、精排用字符 bigram 重叠判序（无网络、可复现）。 */
class DeterministicEvalModel implements ModelPort {
  /** 适配器名（与 ModelPort 契约同形）。 */
  public readonly name = 'deterministic-eval-model';

  /**
   * 生成 mock 输出（按 prompt 形态分派）。
   * @param request 模型请求。
   * @returns 文本输出。
   */
  public async generate(request: ModelRequest): Promise<ModelOutput> {
    const content = String(request.messages?.at(-1)?.content ?? '');
    const candidates = this.candidatesOf(content);
    if (candidates !== null) {
      return { text: this.rank(candidates, this.queryOf(content)) };
    }
    return { text: this.queryOf(content) };
  }

  /**
   * 解析精排候选（`1. 文本` 逐行）。
   * @param prompt 精排 prompt。
   * @returns 候选文本；非精排 prompt 为 null。
   */
  private candidatesOf(prompt: string): string[] | null {
    if (!prompt.includes('只输出编号序列')) return null;
    const lines = prompt.split('\n').filter((line) => /^\s*\d+\.\s/u.test(line));
    return lines.map((line) => line.replace(/^\s*\d+\.\s*/u, ''));
  }

  /**
   * 取「查询：」到候选列表之前的查询文本。
   * @param prompt 精排 prompt。
   * @returns 查询文本。
   */
  private queryOf(prompt: string): string {
    const match = /查询：([\s\S]*?)(?:\n\n候选|\n\n只输出|$)/u.exec(prompt);
    if (match !== null) return match[1].trim();
    const tail = /当前查询：(.+)$/u.exec(prompt);
    return tail !== null ? tail[1].trim() : '';
  }

  /**
   * 按 bigram 重叠度降序输出候选序号（并列保持原序）。
   * @param candidates 候选文本。
   * @param query 查询文本。
   * @returns 空格分隔的 1-based 序号。
   */
  private rank(candidates: readonly string[], query: string): string {
    const queryGrams = DeterministicEvalModel.bigrams(query);
    const scored = candidates.map((text, index) => {
      const grams = DeterministicEvalModel.bigrams(text);
      let overlap = 0;
      for (const gram of queryGrams) if (grams.has(gram)) overlap += 1;
      return { index, score: overlap };
    });
    scored.sort((left, right) => right.score - left.score || left.index - right.index);
    return scored.map((entry) => String(entry.index + 1)).join(' ');
  }

  /**
   * 字符 bigram 集合（去空白/标点；兼容中文）。
   * @param text 原文。
   * @returns bigram 集合。
   */
  private static bigrams(text: string): Set<string> {
    const normalized = text.replace(/[\s\p{P}\p{S}]+/gu, '');
    const grams = new Set<string>();
    for (let i = 0; i < normalized.length - 1; i += 1) {
      grams.add(normalized.slice(i, i + 2));
    }
    return grams;
  }
}

/** 确定性 case 池（答案事实混入 2 条干扰事实；20 case 覆盖 4 组对照）。 */
class InjectionCasePool {
  /** 纯静态类：禁止实例化。 */
  public constructor() {
    throw new Error('InjectionCasePool 是纯静态类，禁止实例化');
  }

  /**
   * 构造 case 池（20 case；答案事实混入 2 条干扰事实——与 M69 既有口径一致）。
   * @param count case 数（1–200）。
   * @returns LongMemEvalCase 形状的用例。
   */
  public static build(count: number = 20): LongMemEvalCase[] {
    const cases: LongMemEvalCase[] = [];
    for (let i = 0; i < count; i += 1) {
      const facts: { text: string }[] = [
        { text: `干扰事实 ${i}-A：关于主题 ${i % 5} 的背景说明` },
        { text: `干扰事实 ${i}-B：与查询无关的填充` },
      ];
      const answer = `答案事实 ${i}：关键实体 entity-${i} 的结论是 value-${i}`;
      facts.splice(i % 2 === 0 ? 0 : 1, 0, { text: answer });
      cases.push({ id: `case-${i}`, question: `entity-${i} 的结论是什么`, answer, facts });
    }
    return cases;
  }
}

/** 单组对照结果行（对比表与机读回执共用形状）。 */
interface InjectionRow {
  /** 组名。 */
  label: string;
  /** 改写/精排开关组合。 */
  mode: string;
  /** recall@k（3 位小数）。 */
  recallAtK: number;
  /** MRR（3 位小数）。 */
  mrr: number;
  /** 命中 case 数。 */
  hits: number;
  /** case 总数。 */
  cases: number;
  /** 本组模型调用次数（机制证据）。 */
  modelCalls: number;
  /** 墙钟毫秒。 */
  wallMs: number;
}

/** 跑批选项。 */
interface InjectionComparisonOptions {
  /** 模型端口（mock 或真实）。 */
  model: ModelPort;
  /** case 池。 */
  cases: readonly LongMemEvalCase[];
  /** 供给条数上界。 */
  maxSnippets: number;
  /** 供给 token 上界。 */
  maxTokens: number;
}

/** 四组对照跑批器。 */
class InjectionComparison {
  /** 模型端口（mock 或真实）。 */
  private readonly model: ModelPort;
  /** 调用计数装饰器（机制证据面）。 */
  private readonly counting: CountingModel;
  /** case 池。 */
  private readonly cases: readonly LongMemEvalCase[];
  /** 供给条数上界。 */
  private readonly maxSnippets: number;
  /** 供给 token 上界。 */
  private readonly maxTokens: number;

  /**
   * @param options 跑批选项。
   */
  public constructor(options: InjectionComparisonOptions) {
    this.model = options.model;
    this.counting = new CountingModel(options.model);
    this.cases = options.cases;
    this.maxSnippets = options.maxSnippets;
    this.maxTokens = options.maxTokens;
  }

  /**
   * 跑四组对照。
   * @returns 各组结果。
   */
  public async run(): Promise<InjectionRow[]> {
    const { LongMemEval } = await importDist('kernel/eval/longMemEval.js');
    const { Bm25MemoryIndex } = await importDist('kernel/adapters/retrieval/bm25MemoryIndex.js');
    const { ModelQueryRewriter } = await importDist('kernel/context/modelQueryRewriter.js');
    const { ModelReranker } = await importDist('kernel/context/modelReranker.js');
    const rewriter = new ModelQueryRewriter(this.counting);
    const reranker = new ModelReranker(this.counting);
    const groups = [
      { label: 'baseline（off/off）', mode: 'off/off', options: {} },
      { label: '+rewriter', mode: 'rewriter', options: { rewriter } },
      { label: '+reranker', mode: 'reranker', options: { reranker } },
      { label: '+both', mode: 'both', options: { rewriter, reranker } },
    ];
    const rows: InjectionRow[] = [];
    for (const group of groups) {
      const callsBefore = this.counting.calls;
      const startedAt = performance.now();
      const report = await LongMemEval.scoreInjection(
        this.cases,
        () => new Bm25MemoryIndex(),
        this.maxSnippets,
        this.maxTokens,
        undefined,
        group.options.rewriter,
        group.options.reranker,
      );
      rows.push({
        label: group.label,
        mode: group.mode,
        recallAtK: Number(report.recallAtK.toFixed(3)),
        mrr: Number(report.mrr.toFixed(3)),
        hits: report.hits,
        cases: report.cases,
        modelCalls: this.counting.calls - callsBefore,
        wallMs: Math.round(performance.now() - startedAt),
      });
    }
    return rows;
  }
}

/** parseArgs 解析结果（CLI 选项全形状）。 */
interface EvalInjectArgs {
  help: boolean;
  provider: string;
  configPath?: string;
  model?: string;
  baseUrl?: string;
  apiKeyEnv?: string;
  outPath?: string;
  cases: number;
  explicitCases?: boolean;
  maxSnippets: number;
  maxTokens: number;
  pool: 'default' | 'discriminating';
}

/** 已解析模型规格的消费侧视图（真实档；密钥不在其中）。 */
type ResolvedModelSpec = RealModelSpec;

/** 机读回执（attestkern-eval-inject/v1）。 */
interface EvalInjectReceipt {
  schema: string;
  meta: {
    generatedAt: string;
    runMode: string;
    provider: string;
    adapter: string;
    model: string;
    baseUrl: string | null;
    pool: string;
    cases: number;
    budget: { maxSnippets: number; maxTokens: number };
    gitCommit: string | null;
    node: string;
    platform: string;
  };
  rows: (InjectionRow & { tier: string })[];
}

/** CLI 解析与入口。 */
class EvalInjectCli {
  /** 纯静态类：禁止实例化。 */
  public constructor() {
    throw new Error('EvalInjectCli 是纯静态类，禁止实例化');
  }

  /**
   * 解析 argv（`--key value` 或 `--key=value`）。
   * @param argv 参数（不含 node 与脚本路径）。
   * @returns 解析结果。
   */
  public static parseArgs(argv: readonly string[]): EvalInjectArgs {
    const values = new Map<string, string>();
    for (let i = 0; i < argv.length; i += 1) {
      const argument = argv[i];
      if (!argument.startsWith('--')) continue;
      const [key, inline] = argument.slice(2).split('=', 2);
      if (inline !== undefined) {
        values.set(key, inline);
        continue;
      }
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        values.set(key, next);
        i += 1;
      } else {
        values.set(key, 'true');
      }
    }
    /** 解析正整数（非法即抛，不静默取缺省）。 */
    const positiveInt = (key: string, fallback: number): number => {
      const raw = values.get(key);
      if (raw === undefined) return fallback;
      const parsed = Number(raw);
      if (!Number.isInteger(parsed) || parsed <= 0) {
        throw new ModelSpecError('EVAL_ARGUMENT_INVALID', `--${key} 需要正整数，读到「${raw}」`);
      }
      return parsed;
    };
    const explicitCases = values.get('cases');
    return {
      help: values.has('help'),
      provider: values.get('provider') ?? 'mock',
      ...(values.has('config') ? { configPath: values.get('config') } : {}),
      ...(values.has('model') ? { model: values.get('model') } : {}),
      ...(values.has('base-url') ? { baseUrl: values.get('base-url') } : {}),
      ...(values.has('api-key-env') ? { apiKeyEnv: values.get('api-key-env') } : {}),
      ...(values.has('out') ? { outPath: resolve(values.get('out')!) } : {}),
      cases: positiveInt('cases', 20),
      ...(explicitCases !== undefined ? { explicitCases: true } : {}),
      maxSnippets: positiveInt('max-snippets', 4),
      maxTokens: positiveInt('max-tokens', 600),
      pool: EvalInjectCli.poolOf(values.get('pool')),
    };
  }

  /**
   * 解析 case 池选项（M97：缺省池 / 区分性三级池；非法值 fail-closed）。
   * @param raw 原始参数。
   * @returns 池标识。
   */
  public static poolOf(raw: string | undefined): 'default' | 'discriminating' {
    if (raw === undefined || raw === 'default') return 'default';
    if (raw === 'discriminating') return 'discriminating';
    throw new ModelSpecError(
      'EVAL_ARGUMENT_INVALID',
      `--pool 只接受 default | discriminating，读到「${String(raw)}」`,
    );
  }

  /**
   * 运行一次对照。
   * @param argv 参数。
   * @returns 退出码（0 绿 / 1 运行失败 / 2 配置或凭据未就绪）。
   */
  public static async main(argv: readonly string[]): Promise<number> {
    let args: EvalInjectArgs;
    let spec;
    try {
      args = EvalInjectCli.parseArgs(argv);
      if (args.help) {
        EvalInjectCli.printHelp();
        return 0;
      }
      spec = await ModelPortFactory.resolve({
        provider: args.provider,
        configPath: args.configPath,
        model: args.model,
        baseUrl: args.baseUrl,
        apiKeyEnv: args.apiKeyEnv,
      });
    } catch (error) {
      if (error instanceof ModelSpecError) {
        // ModelSpecError 在构造器赋值 code 但类体未声明字段——按运行时实际形状读取
        // （宿主文件补上字段声明后，此交叉断言自动退化为冗余）。
        const specError = error as ModelSpecError & { readonly code: string };
        console.error(`[eval:inject] ${specError.code}：${error.message}`);
        return 2;
      }
      console.error(`[eval:inject] 参数解析失败：${error instanceof Error ? error.message : String(error)}`);
      return 2;
    }

    const model =
      spec.kind === 'mock' ? new DeterministicEvalModel() : await ModelPortFactory.createPort(spec);
    if (spec.kind === 'real') {
      const probe = await EvalInjectCli.probe(model, spec);
      if (probe !== null) return probe;
    }
    // M97：case 池选择——缺省池（单 bundle）或区分性三级池（easy/medium/hard 各一 bundle）。
    // 区分性池每级条数标定域 ≤10（别名表 20 / id 域 40）；**显式**超限 fail-closed
    // （静默钳制会让 receipt 与请求对不上账——review-r13 P2-7），未指定时用标定域缺省 10。
    if (args.pool === 'discriminating' && args.explicitCases === true && args.cases > 10) {
      console.error('[eval:inject] EVAL_ARGUMENT_INVALID：--pool discriminating 时 --cases ≤ 10（池标定域），读到「' + String(args.cases) + '」');
      return 2;
    }
    const bundles =
      args.pool === 'discriminating'
        ? (await import('./eval/fixtures/discriminatingPool.mjs')).DiscriminatingPool.build(
            args.explicitCases === true ? args.cases : 10,
          )
        : [{ tier: 'default', cases: InjectionCasePool.build(args.cases) }];
    let rows: (InjectionRow & { tier: string })[];
    try {
      rows = [];
      for (const bundle of bundles) {
        const comparison = new InjectionComparison({
          model,
          cases: [...bundle.cases],
          maxSnippets: args.maxSnippets,
          maxTokens: args.maxTokens,
        });
        for (const row of await comparison.run()) {
          rows.push({ tier: bundle.tier, ...row });
        }
      }
    } catch (error) {
      console.error(`[eval:inject] 跑批失败：${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }

    const receipt: EvalInjectReceipt = {
      schema: 'attestkern-eval-inject/v1',
      meta: {
        generatedAt: new Date().toISOString(),
        runMode: spec.kind,
        provider: spec.provider,
        adapter: spec.kind === 'real' ? spec.adapter : 'deterministic',
        model: spec.model,
        baseUrl: spec.kind === 'real' ? spec.baseUrl : null,
        pool: args.pool,
        cases: bundles.reduce((sum, bundle) => sum + bundle.cases.length, 0),
        budget: { maxSnippets: args.maxSnippets, maxTokens: args.maxTokens },
        gitCommit: EvalInjectCli.gitCommit(),
        node: process.version,
        platform: process.platform,
      },
      rows,
    };
    EvalInjectCli.print(receipt);
    if (args.outPath !== undefined) {
      mkdirSync(dirname(args.outPath), { recursive: true });
      writeFileSync(args.outPath, `${JSON.stringify(receipt, null, 2)}\n`);
      console.log(`\nJSON 已落盘：${args.outPath}`);
    }
    return 0;
  }

  /**
   * 真实模型联通性探针（一次最小调用）。
   *
   * 为什么必须探：改写/精排端口自身 fail-closed（异常回退原序），端点不可达时四组
   * 质量数字会静默退化成 baseline——那是最危险的「看起来是真实数字」。先探活，
   * 不可达即 fail-closed 退出，绝不把降级结果写进回填表。
   * @param model 真实模型端口。
   * @param spec 模型规格（仅用于错误描述，不含密钥）。
   * @returns 失败时返回退出码 2；探活通过返回 null。
   */
  public static async probe(model: ModelPort, spec: ResolvedModelSpec): Promise<number | null> {
    try {
      await model.generate({
        messages: [{ role: 'user', content: 'Reply with the single word: ok' }],
        tools: [],
      });
      return null;
    } catch (error) {
      console.error(
        `[eval:inject] MODEL_UNREACHABLE：provider「${spec.provider}」/ 模型「${spec.model}」` +
          ` 探活失败（${error instanceof Error ? error.message : String(error)}）；` +
          '不写入回填表（端点不可达时改写/精排会静默回退，四组数字将失去对照意义）',
      );
      return 2;
    }
  }

  /**
   * 打印对比表（mock 与 real 的措辞不同，避免把机制证明读成质量结论）。
   * @param receipt 回执。
   */
  public static print(receipt: EvalInjectReceipt): void {
    const { meta, rows } = receipt;
    const modeLabel =
      meta.runMode === 'mock'
        ? 'mock 适配器——数字只证明对照机制闭环'
        : `真实模型 ${meta.provider}/${meta.model}`;
    console.log(`检索质量对照（M73 回填档；${modeLabel}；pool=${meta.pool}）\n`);
    console.log('| 池 | 组 | recall@k | MRR | hits/cases | 模型调用 | 墙钟 |');
    console.log('| -- | -- | -------- | --- | ---------- | -------- | ---- |');
    for (const row of rows) {
      console.log(
        `| ${row.tier} | ${row.label} | ${row.recallAtK} | ${row.mrr} | ${row.hits}/${row.cases} | ${row.modelCalls} | ${row.wallMs}ms |`,
      );
    }
    console.log(
      meta.runMode === 'mock'
        ? '\n结论口径：mock 组质量数字饱和（该 case 池对 BM25 是天花板），「模型调用」列证明改写/精排确实被执行；质量差异需真实模型回填。'
        : `\n结论口径：本次为真实模型调用（${meta.adapter} @ ${meta.baseUrl}），数字可回填 RESEARCH-G §7。`,
    );
  }

  /**
   * 当前 git 短提交（无 git/非仓库时返回 null，不阻断评测）。
   * @returns 短 SHA 或 null。
   */
  public static gitCommit(): string | null {
    try {
      return execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
    } catch {
      return null;
    }
  }

  /** 打印用法。 */
  public static printHelp(): void {
    console.log(`检索质量对照（M69/M73）

用法：
  node scripts/evalInject.ts [--provider mock|deepseek|openai|anthropic|ollama] [选项]

选项：
  --provider <id>      模型来源（缺省 mock；真实档从 scripts/eval/models.json 解析）
  --config <path>      provider 配置路径（缺省 scripts/eval/models.json）
  --model <name>       覆盖模型名
  --base-url <url>     覆盖端点
  --api-key-env <ENV>  覆盖凭据环境变量名
  --cases <n>          case 数（缺省 20；区分性池为每级条数，上限 10）
  --pool <id>          case 池：default（缺省池，饱和档）| discriminating（M97 三级：easy/medium/hard——hard 档含交叉引用污染与别名释义，对 BM25 有区分度）
  --max-snippets <n>   供给条数上界（缺省 4）
  --max-tokens <n>     供给 token 上界（缺省 600）
  --out <path>         JSON 落盘路径
  --help               显示本帮助

真实档示例：
  DEEPSEEK_API_KEY=... node scripts/evalInject.ts --provider deepseek --out .tmp/eval-deepseek.json`);
  }
}

process.exitCode = await EvalInjectCli.main(process.argv.slice(2));
