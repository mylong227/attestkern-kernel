#!/usr/bin/env node
/**
 * 检索质量对照自动化（M69）：LongMemEval 注入模式的**一键对照面**——
 * 同一确定性 case 池，改写/精排 on/off 三组跑批，recall@k / MRR 对比表 + JSON 落盘。
 *
 * 用途：真实模型部署时的**回填机制**——把 mock 适配器换成真实模型后跑本脚本，
 * 数字回填 docs/RESEARCH-2026-11G.md §7（当前 mock 数字只证明对照机制闭环，
 * 不代表真实模型质量——诚实边界）。
 *
 * 运行：`npm run eval:inject`（= build + 本脚本；零网络，mock 适配器确定性输出）。
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const importDist = async (relPath) => {
  const url = new URL(`file:///${repoRoot.replace(/\\/g, '/')}/dist/${relPath}`);
  try {
    return await import(url.href);
  } catch (error) {
    throw new Error(`无法加载 dist/${relPath}（${error.code ?? error.message}）。先执行 npm run build。`);
  }
}

const { LongMemEval } = await importDist('kernel/eval/longMemEval.js');
const { Bm25MemoryIndex } = await importDist('kernel/adapters/retrieval/bm25MemoryIndex.js');
const { ModelQueryRewriter } = await importDist('kernel/context/modelQueryRewriter.js');
const { ModelReranker } = await importDist('kernel/context/modelReranker.js');

/** 确定性 mock 模型：改写 = 前缀补充上下文（确定性）；精排 = 原样回退（mock 无语义能力）。 */
const makeMockModel = () => ({
  name: 'mock-rewrite-model',
  generate: async ({ messages }) => {
    const content = String(messages?.at(-1)?.content ?? '');
    const match = /当前查询：(.+)$/u.exec(content);
    return { text: match !== null ? `[改写] ${match[1]}` : content };
  },
});

/** 确定性 case 池（20 case；答案事实混入 3–8 条干扰事实）。 */
const buildCases = () => {
  const cases = [];
  for (let i = 0; i < 20; i++) {
    const facts = [{ text: `干扰事实 ${i}-A：关于主题 ${i % 5} 的背景说明` }, { text: `干扰事实 ${i}-B：与查询无关的填充` }];
    const answer = `答案事实 ${i}：关键实体 entity-${i} 的结论是 value-${i}`;
    facts.splice(i % 2 === 0 ? 0 : 1, 0, { text: answer });
    cases.push({ id: `case-${i}`, question: `entity-${i} 的结论是什么`, answer, facts });
  }
  return cases;
};

const runMode = async (label, options) => {
  const t0 = performance.now();
  const report = await LongMemEval.scoreInjection(
    buildCases(),
    () => new Bm25MemoryIndex(),
    4,
    600,
    undefined,
    options.rewriter,
    options.reranker,
  );
  const wallMs = Math.round(performance.now() - t0);
  return {
    label,
    recallAtK: +report.recallAtK.toFixed(3),
    mrr: +report.mrr.toFixed(3),
    hits: report.hits,
    cases: report.cases,
    wallMs,
  };
};

const model = makeMockModel();
const rewriter = new ModelQueryRewriter(model);
const reranker = new ModelReranker(model);

const rows = [
  await runMode('baseline（off/off）', {}),
  await runMode('+rewriter（mock）', { rewriter }),
  await runMode('+reranker（mock）', { reranker }),
  await runMode('+both（mock）', { rewriter, reranker }),
];

const outPath = (() => {
  const i = process.argv.indexOf('--out');
  return i >= 0 && process.argv[i + 1] ? resolve(process.argv[i + 1]) : undefined;
})();

console.log('检索质量对照（M69 自动化；mock 适配器——数字只证明对照机制闭环）\n');
console.log('| 组 | recall@k | MRR | hits/cases | 墙钟 |');
console.log('| -- | -------- | --- | ---------- | ---- |');
for (const row of rows) {
  console.log(`| ${row.label} | ${row.recallAtK} | ${row.mrr} | ${row.hits}/${row.cases} | ${row.wallMs}ms |`);
}
console.log('\n对照结论：四组 recall@k 差异在 mock 适配器的确定性变换范围内——真实模型质量需换');
console.log('adapter 回填（诚实边界见 docs/RESEARCH-2026-11G.md §3）。');

if (outPath !== undefined) {
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, `${JSON.stringify({ meta: { date: new Date().toISOString() }, rows }, null, 2)}\n`);
  console.log(`\nJSON 已落盘：${outPath}`);
}
