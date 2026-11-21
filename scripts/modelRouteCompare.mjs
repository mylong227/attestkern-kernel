#!/usr/bin/env node
/**
 * 多模型路由质量对照（M75）。
 *
 * 回答的问题不是「哪个模型最强」，而是：**同一组任务、同一组候选模型，不同路由策略
 * 换来什么质量/延迟/成本权衡**。内核 `ModelRouter` 已有 7 种策略（least-cost /
 * round-robin / by-task / by-context / by-role / ucb1 / health-fallback），但此前只有
 * 单测级的「选了谁」，没有跨策略的质量-成本对照面。本脚本把它做成可复现跑批：
 *
 *  - **mock 档（缺省）**：三个确定性档位模型（cheap / mid / premium，质量/延迟/单价/
 *    可用性都固定）+ 12 条**可判分**任务（code / reason / general 各 4 条），零网络、可复现。
 *    正确样本输出任务答案（`expect` 随请求下发；mock 不会做题，只按档位质量决定是否答对）。
 *  - **real 档**：`--real-config <json>` 列出多个 provider/model，经 `ModelPortFactory`
 *    构造真实端口并逐个探活；同一任务集跑同一批策略，质量 = 期望答案命中，真实模型必须自己算对。
 *
 * 诚实边界：mock 档的质量是**构造出来的档位参数**，用于验证「路由策略确实按声明的
 * 权衡工作」；真实模型质量必须用 real 档回填，不能把 mock 数字当模型评测。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';

import { ModelPortFactory, ModelSpecError } from './lib/modelPortFactory.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIST_BASE = REPO_ROOT.replace(/\\/g, '/');

/** 动态加载 dist 产物（脚本在 `npm run build` 之后执行）。 */
const importDist = async (relativePath) => {
  const url = new URL(`file:///${DIST_BASE}/dist/${relativePath}`);
  try {
    return await import(url.href);
  } catch (error) {
    throw new Error(
      `无法加载 dist/${relativePath}（${error.code ?? error.message}）。先执行 npm run build。`,
    );
  }
};

/**
 * 任务集（12 条；code / reason / general 各 4）。
 *
 * 2026-11-14（R2 回填暴露口径伪影后重建）：每条任务都有**可判分的确定性答案**，
 * prompt 明确要求「只输出答案」，`expect` 不出现于 prompt 文本（防回显误判）。
 * mock 档通过请求上的 `expect` 字段按构造输出该答案；真实模型必须自己算对。
 */
class RouteTaskPool {
  /** 纯静态类：禁止实例化。 */
  constructor() {
    throw new Error('RouteTaskPool 是纯静态类，禁止实例化');
  }

  /**
   * 构造任务集。
   * @returns {{id: string, category: 'code'|'reason'|'general', role: 'coder'|'reasoner'|'general', prompt: string, expect: string}[]} 任务。
   */
  static build() {
    /** @type {Array<{category: 'code' | 'reason' | 'general', role: 'coder' | 'reasoner' | 'general', prompt: string, expect: string}>} */
    const definitions = [
      { category: 'code', role: 'coder', prompt: '用一行 Python 表达式求 2 的 10 次方，只输出十进制结果。', expect: '1024' },
      { category: 'code', role: 'coder', prompt: "Python 表达式 len('omniharness') 的值是多少？只输出数字。", expect: '11' },
      { category: 'code', role: 'coder', prompt: 'SQL 表 t 恰有三行，SELECT COUNT(*) FROM t 的结果是多少？只输出数字。', expect: '3' },
      { category: 'code', role: 'coder', prompt: 'JS 表达式 [1,2,3].reduce((a,b)=>a+b,0) 的结果是多少？只输出数字。', expect: '6' },
      { category: 'reason', role: 'reasoner', prompt: 'A 比 B 多 5 元，B 比 C 多 3 元，A 比 C 多多少元？只输出数字。', expect: '8' },
      { category: 'reason', role: 'reasoner', prompt: '一个数加 7 等于 19，这个数是多少？只输出数字。', expect: '12' },
      { category: 'reason', role: 'reasoner', prompt: '三件商品分别是四元、五元、六元，总价多少元？只输出数字。', expect: '15' },
      { category: 'reason', role: 'reasoner', prompt: '从十开始连续减三两次，结果是多少？只输出数字。', expect: '4' },
      { category: 'general', role: 'general', prompt: "把字符串 'ab' 重复三次，只输出结果。", expect: 'ababab' },
      { category: 'general', role: 'general', prompt: "单词 'level' 首字母与末字母相同吗？只输出小写英文答案。", expect: 'yes' },
      { category: 'general', role: 'general', prompt: '写出 1 到 5 之间所有偶数，只输出升序结果并用逗号分隔。', expect: '2,4' },
      { category: 'general', role: 'general', prompt: '今天是 2026 年 11 月 14 日，十年后的年份是多少？只输出四位数字。', expect: '2036' },
    ];
    return definitions.map((definition, index) => ({
      ...definition,
      id: `task-${index}`,
    }));
  }
}

/** mock 模型档位（质量/延迟/单价/失败节律全部是显式参数）。 */
class MockRouteProfile {
  /**
   * @param {object} options 档位参数。
   * @param {string} options.name 模型标识。
   * @param {number} options.quality 正确率（0–1，构造参数）。
   * @param {number} options.latencyMs 每次调用模拟延迟。
   * @param {{inputPer1M: number, outputPer1M: number}} options.pricing 单价。
   * @param {number} [options.failureEvery] 每 N 次调用失败一次（可用性档位）；0 = 不失败。
   * @param {number} [options.seed] 正确性哈希种子（保证同档位可复现）。
   * @param {number} [options.maxContextTokens] 上下文窗口（by-context 策略用）。
   */
  constructor(options) {
    this.name = options.name;
    this.quality = options.quality;
    this.latencyMs = options.latencyMs;
    this.pricing = options.pricing;
    this.failureEvery = options.failureEvery ?? 0;
    this.seed = options.seed ?? 0;
    this.maxContextTokens = options.maxContextTokens;
    this.calls = 0;
  }

  /**
   * 生成 mock 输出（正确性由档位质量 + 稳定哈希决定）。
   * @param {object} request 模型请求。
   * @returns {Promise<object>} 文本 + 用量。
   */
  async generate(request) {
    this.calls += 1;
    if (this.failureEvery > 0 && this.calls % this.failureEvery === 0) {
      throw new Error(`mock 档位 ${this.name} 的第 ${this.calls} 次调用模拟不可用`);
    }
    await sleep(this.latencyMs);
    const prompt = String(request.messages?.at(-1)?.content ?? '');
    // 任务序号优先取显式 taskId（`task-3`），无则退化为 prompt 里的首个数字。
    const idMatch = /(\d+)/u.exec(String(request.taskId ?? prompt));
    const taskIndex = idMatch !== null ? Number(idMatch[1]) : 0;
    const bucket = (taskIndex * 37 + this.seed) % 100;
    const correct = bucket < Math.round(this.quality * 100);
    // 正确样本输出任务的可判分答案（mock 不需要会做题，只按档位质量决定是否答对）。
    const expected = typeof request.expect === 'string' && request.expect !== '' ? request.expect : `ANSWER-${taskIndex}`;
    const text = correct ? expected : `错误答案（${this.name} 未命中）`;
    return {
      text,
      usage: {
        promptTokens: Math.ceil(prompt.length / 4),
        completionTokens: Math.ceil(text.length / 4),
      },
    };
  }
}

/** 计量装饰器：记录调用数 / token / 成本 / 失败（成本口径与 RoutePricing 同源）。 */
class MeteredModel {
  /**
   * @param {object} adapter 底层模型端口。
   * @param {string} model 模型标识。
   * @param {{inputPer1M: number, outputPer1M: number}} pricing 单价。
   */
  constructor(adapter, model, pricing) {
    this.adapter = adapter;
    this.name = model;
    this.pricing = pricing;
    this.calls = 0;
    this.promptTokens = 0;
    this.completionTokens = 0;
    this.costUsd = 0;
    this.failures = 0;
  }

  /**
   * 转发一次生成并累计读数。
   * @param {object} request 模型请求。
   * @returns {Promise<object>} 底层输出。
   */
  async generate(request) {
    this.calls += 1;
    try {
      const output = await this.adapter.generate(request);
      const promptTokens = output.usage?.promptTokens ?? 0;
      const completionTokens = output.usage?.completionTokens ?? 0;
      this.promptTokens += promptTokens;
      this.completionTokens += completionTokens;
      this.costUsd +=
        (promptTokens / 1_000_000) * this.pricing.inputPer1M +
        (completionTokens / 1_000_000) * this.pricing.outputPer1M;
      return output;
    } catch (error) {
      this.failures += 1;
      throw error;
    }
  }
}

/** 一个策略的跑批结果。 */
class RouteStrategyRun {
  /**
   * @param {string} strategy 策略名。
   * @param {object[]} tasks 任务集。
   * @param {object[]} metered 计量模型（entries 顺序）。
   */
  constructor(strategy, tasks, metered) {
    this.strategy = strategy;
    this.tasks = tasks;
    this.metered = metered;
  }

  /**
   * 执行跑批。
   * @param {object} router 已装配的 ModelRouter。
   * @returns {Promise<object>} 汇总行。
   */
  async run(router) {
    const latencies = [];
    /** 未命中的任务 id（2026-11-15：聚合行无法定因，逐题明细进回执）。 */
    const misses = [];
    let correct = 0;
    for (const task of this.tasks) {
      const startedAt = performance.now();
      try {
        const output = await router.generate({
          messages: [{ role: 'user', content: task.prompt }],
          tools: [],
          role: task.role,
          // 任务契约随请求下发：mock 档据此输出可判分答案；真实适配器忽略这两个字段。
          taskId: task.id,
          expect: task.expect,
        });
        latencies.push(performance.now() - startedAt);
        if (String(output.text ?? '').includes(task.expect)) {
          correct += 1;
        } else {
          misses.push(task.id);
        }
      } catch {
        latencies.push(performance.now() - startedAt);
        misses.push(task.id);
      }
    }
    const sorted = [...latencies].sort((left, right) => left - right);
    const p50 = sorted.length === 0 ? 0 : sorted[Math.floor(sorted.length / 2)];
    const callsByModel = Object.fromEntries(
      this.metered.map((model) => [model.name, model.calls]),
    );
    return {
      strategy: this.strategy,
      quality: Number((correct / this.tasks.length).toFixed(3)),
      correct,
      tasks: this.tasks.length,
      misses,
      avgLatencyMs: Number((latencies.reduce((sum, value) => sum + value, 0) / latencies.length).toFixed(2)),
      p50LatencyMs: Number((p50 ?? 0).toFixed(2)),
      costUsd: Number(this.metered.reduce((sum, model) => sum + model.costUsd, 0).toFixed(8)),
      failures: this.metered.reduce((sum, model) => sum + model.failures, 0),
      callsByModel,
    };
  }
}

/** 对照跑批器：同一任务集 × 六种策略。 */
class RouteBench {
  /**
   * @param {object} options 跑批选项。
   * @param {object[]} options.tasks 任务集。
   * @param {object[]} options.profiles mock 档位。
   */
  constructor(options) {
    this.tasks = options.tasks;
    this.profiles = options.profiles;
  }

  /**
   * 跑全部策略。
   * @returns {Promise<object[]>} 每个策略一行。
   */
  async runAll() {
    const { ModelRouter } = await importDist('kernel/adapters/model/modelRouter.js');
    const order = [
      'round-robin',
      'least-cost',
      'by-task',
      'by-context',
      'by-role',
      'ucb1',
      'health-fallback',
    ];
    const rows = [];
    for (const strategy of order) {
      const metered = this.profiles.map(
        (profile) => new MeteredModel(profile, profile.name, profile.pricing),
      );
      // health-fallback 的语义是「先试最好的、失败再降级」：按 premium → mid → cheap 排列；
      // 其余策略保持 cheap → mid → premium（by-task 的 entries[0/1] 与 least-cost 的首选都靠它）。
      const ordered =
        strategy === 'health-fallback' ? [...metered].reverse() : metered;
      const entries = ordered.map((adapter) => ({
        adapter,
        model: adapter.name,
        pricing: adapter.pricing,
        ...(this.profileWindowOf(adapter.name) !== undefined
          ? { maxContextTokens: this.profileWindowOf(adapter.name) }
          : {}),
      }));
      // 角色映射按**实际候选顺序**派生（不能硬编码 mock 名：real 档的模型名由配置决定）：
      // coder → 最强/最后一位，reasoner → 中间位，general → 第一位。
      const names = ordered.map((adapter) => adapter.name);
      const roles = {
        coder: names.at(-1),
        reasoner: names[Math.min(1, names.length - 1)],
        general: names[0],
      };
      const router = new ModelRouter({ entries, strategy, roles });
      const run = new RouteStrategyRun(strategy, this.tasks, metered);
      rows.push(await run.run(router));
    }
    return rows;
  }

  /**
   * 按模型名取上下文窗口（by-context 策略用；真实档位可缺省）。
   * @param {string} name 模型标识。
   * @returns {number | undefined} 窗口 token 数。
   */
  profileWindowOf(name) {
    return this.profiles.find((profile) => profile.name === name)?.maxContextTokens;
  }
}

/** CLI 入口。 */
class RouteCompareCli {
  /** 纯静态类：禁止实例化。 */
  constructor() {
    throw new Error('RouteCompareCli 是纯静态类，禁止实例化');
  }

  /**
   * 解析 argv。
   * @param {readonly string[]} argv 参数。
   * @returns {{help: boolean, outPath?: string, realConfig?: string}} 解析结果。
   */
  static parseArgs(argv) {
    const values = new Map();
    for (let i = 0; i < argv.length; i += 1) {
      if (!argv[i].startsWith('--')) continue;
      const [key, inline] = argv[i].slice(2).split('=', 2);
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
    return {
      help: values.has('help'),
      ...(values.has('out') ? { outPath: resolve(values.get('out')) } : {}),
      ...(values.has('real-config') ? { realConfig: resolve(values.get('real-config')) } : {}),
    };
  }

  /**
   * 跑一次对照。
   * @param {readonly string[]} argv 参数。
   * @returns {Promise<number>} 退出码（0 / 1 / 2）。
   */
  static async main(argv) {
    let args;
    try {
      args = RouteCompareCli.parseArgs(argv);
    } catch (error) {
      console.error(`[route:compare] 参数解析失败：${error instanceof Error ? error.message : String(error)}`);
      return 2;
    }
    if (args.help) {
      RouteCompareCli.printHelp();
      return 0;
    }
    let profiles;
    let specDescriptions = [];
    try {
      if (args.realConfig !== undefined) {
        const loaded = await RouteCompareCli.loadRealProfiles(args.realConfig);
        profiles = loaded.profiles;
        specDescriptions = loaded.descriptions;
      } else {
        profiles = RouteCompareCli.mockProfiles();
        specDescriptions = profiles.map((profile) => ({
          provider: 'mock',
          model: profile.name,
          quality: profile.quality,
          latencyMs: profile.latencyMs,
        }));
      }
    } catch (error) {
      if (error instanceof ModelSpecError) {
        console.error(`[route:compare] ${error.code}：${error.message}`);
        return 2;
      }
      console.error(`[route:compare] 模型配置失败：${error instanceof Error ? error.message : String(error)}`);
      return 2;
    }
    const tasks = RouteTaskPool.build();
    const bench = new RouteBench({ tasks, profiles });
    const rows = await bench.runAll();
    const receipt = {
      schema: 'omni-route-compare/v1',
      meta: {
        generatedAt: new Date().toISOString(),
        runMode: args.realConfig === undefined ? 'mock' : 'real',
        tasks: tasks.length,
        models: specDescriptions,
        gitCommit: RouteCompareCli.gitCommit(),
        node: process.version,
        platform: process.platform,
      },
      rows,
    };
    RouteCompareCli.print(receipt);
    if (args.outPath !== undefined) {
      mkdirSync(dirname(args.outPath), { recursive: true });
      writeFileSync(args.outPath, `${JSON.stringify(receipt, null, 2)}\n`);
      console.log(`\nJSON 已落盘：${args.outPath}`);
    }
    return 0;
  }

  /** 缺省 mock 档位（质量/延迟/单价/失败节律全部显式）。 */
  static mockProfiles() {
    return [
      new MockRouteProfile({
        name: 'mock-cheap',
        quality: 0.45,
        latencyMs: 2,
        pricing: { inputPer1M: 0.1, outputPer1M: 0.2 },
        maxContextTokens: 8_000,
        seed: 11,
      }),
      new MockRouteProfile({
        name: 'mock-mid',
        quality: 0.8,
        latencyMs: 6,
        pricing: { inputPer1M: 0.5, outputPer1M: 1.5 },
        maxContextTokens: 32_000,
        seed: 23,
      }),
      new MockRouteProfile({
        name: 'mock-premium',
        quality: 0.97,
        latencyMs: 14,
        pricing: { inputPer1M: 3, outputPer1M: 9 },
        maxContextTokens: 128_000,
        failureEvery: 4,
        seed: 37,
      }),
    ];
  }

  /**
   * 从 JSON 装载真实模型档位（每条 provider/model 经共享工厂构造并探活）。
   * @param {string} configPath 配置路径（`{entries:[{provider, model?, pricing?}]}`）。
   * @returns {Promise<{profiles: object[], descriptions: object[]}>} 端口与脱敏描述。
   */
  static async loadRealProfiles(configPath) {
    const { Shape } = await importDist('kernel/util/shapeGuard.js');
    const pricingShape = Shape.objectOf({
      inputPer1M: Shape.isNumber,
      outputPer1M: Shape.isNumber,
    });
    const entryShape = Shape.objectOf({
      provider: Shape.isString,
      model: Shape.optional(Shape.isString),
      baseUrl: Shape.optional(Shape.isString),
      apiKeyEnv: Shape.optional(Shape.isString),
      pricing: Shape.optional(pricingShape),
      maxContextTokens: Shape.optional(Shape.isInteger),
    });
    let raw;
    try {
      raw = JSON.parse(readFileSync(configPath, 'utf8'));
    } catch (error) {
      throw new ModelSpecError(
        'ROUTE_CONFIG_INVALID',
        `实模配置不可读或非法 JSON：${configPath}（${error instanceof Error ? error.message : String(error)}）`,
      );
    }
    if (!Array.isArray(raw.entries) || raw.entries.length === 0) {
      throw new ModelSpecError('ROUTE_CONFIG_INVALID', '实模配置需要非空 entries 数组');
    }
    if (!Shape.arrayOf(entryShape)(raw.entries)) {
      throw new ModelSpecError(
        'ROUTE_CONFIG_INVALID',
        'entries 形状不合法：每项需 {provider, model?, baseUrl?, apiKeyEnv?, pricing?, maxContextTokens?}',
      );
    }
    const profiles = [];
    const descriptions = [];
    for (const entry of raw.entries) {
      const spec = await ModelPortFactory.resolve({
        provider: entry.provider,
        model: entry.model,
        baseUrl: entry.baseUrl,
        apiKeyEnv: entry.apiKeyEnv,
      });
      const port = await ModelPortFactory.createPort(spec);
      try {
        await port.generate({ messages: [{ role: 'user', content: 'Reply with: ok' }], tools: [] });
      } catch (error) {
        throw new ModelSpecError(
          'MODEL_UNREACHABLE',
          `provider「${spec.provider}」/ 模型「${spec.model}」探活失败（${
            error instanceof Error ? error.message : String(error)
          }）`,
        );
      }
      const pricing = entry.pricing ?? { inputPer1M: 1, outputPer1M: 3 };
      const profile = new MeteredModel(port, spec.model, pricing);
      // 可选窗口随 entry 带入，供 by-context 策略使用（mock 档由 profile 自带）。
      (/** @type {{ maxContextTokens?: number }} */ (profile)).maxContextTokens = entry.maxContextTokens;
      profiles.push(profile);
      descriptions.push({
        provider: spec.provider,
        model: spec.model,
        adapter: spec.adapter,
        baseUrl: spec.baseUrl,
        pricing,
        ...(entry.maxContextTokens !== undefined
          ? { maxContextTokens: entry.maxContextTokens }
          : {}),
      });
    }
    return { profiles, descriptions };
  }

  /** 打印对照表。 */
  static print(receipt) {
    const mode =
      receipt.meta.runMode === 'mock'
        ? 'mock 档位（质量/延迟/单价为构造参数，只验证策略权衡）'
        : `真实模型 × ${String(receipt.meta.models.length)}`;
    console.log(`多模型路由质量对照（M75；${mode}）\n`);
    console.log('| 策略 | 质量 | 正确/任务 | 平均延迟 | p50 | 成本 USD | 失败 | 调用分布 |');
    console.log('| ---- | ---- | --------- | -------- | --- | -------- | ---- | -------- |');
    for (const row of receipt.rows) {
      const calls = Object.entries(row.callsByModel)
        .map(([model, count]) => `${model}:${String(count)}`)
        .join(' ');
      console.log(
        `| ${row.strategy} | ${row.quality.toFixed(3)} | ${String(row.correct)}/${String(row.tasks)} | ` +
          `${row.avgLatencyMs.toFixed(2)}ms | ${row.p50LatencyMs.toFixed(2)}ms | ` +
          `${row.costUsd.toFixed(8)} | ${String(row.failures)} | ${calls} |`,
      );
    }
    console.log(
      '\n读取口径：质量 = 期望子串命中率；成本按每条 entry 的单价 × 实际 usage；失败 = 适配器抛错次数。',
    );
    for (const row of receipt.rows) {
      if (Array.isArray(row.misses) && row.misses.length > 0) {
        console.log(`未命中：${row.strategy} → ${row.misses.join(', ')}`);
      }
    }
  }

  /** 当前 git 短提交（无 git 时为 null）。 */
  static gitCommit() {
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
  static printHelp() {
    console.log(`多模型路由质量对照（M75）

用法：
  node scripts/modelRouteCompare.mjs [--out <path>] [--real-config <path>]

缺省安装三个 mock 档位（cheap/mid/premium）跑七种策略；
--real-config 指向 {entries:[{provider, model?, baseUrl?, apiKeyEnv?, pricing?, maxContextTokens?}]}
的 JSON：每条 entry 可覆盖端点/凭据环境变量名/上下文窗口，经共享模型工厂构造真实端口并
逐个探活（缺凭据/不可达 fail-closed）。

示例：
  npm run route:compare -- --out .tmp/route-compare-mock.json
  npm run route:compare -- --real-config scripts/eval/route-models.example.json --out .tmp/route-real.json`);
  }
}

process.exitCode = await RouteCompareCli.main(process.argv.slice(2));
