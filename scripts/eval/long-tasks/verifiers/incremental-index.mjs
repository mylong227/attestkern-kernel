// incremental-index 机械验收器：固定种子 200 步操作序列，逐次对齐 oracle + op 计数上界。
import { createRequire } from 'node:module';

const require2 = createRequire(process.cwd() + "/");
const { SearchIndex } = require2("./src/index.js");
const { NaiveOracle } = require2("./src/naiveOracle.js");

const stableStringify = (value) => {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
};

// mulberry32 固定种子伪随机（确定性序列）。
const makeRng = (seed) => {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const rng = makeRng(20261128);
const pick = (values) => values[Math.floor(rng() * values.length)];

const VOCAB = Array.from({ length: 20 }, (_, index) => `w${String(index).padStart(2, "0")}`);
const DOC_IDS = Array.from({ length: 24 }, (_, index) => `d${String(index + 1).padStart(2, "0")}`);
const STEP_COUNT = 200;

// 8 个词有放回采样（允许文档内重复，覆盖同词计数）。
const randomText = () =>
  Array.from({ length: 8 }, () => pick(VOCAB)).join(" ");

const incOps = [];
const oracleOps = [];
const inc = new SearchIndex({ opLog: incOps });
const oracle = new NaiveOracle({ opLog: oracleOps });

const assertQueryAgrees = (term, label) => {
  const incResult = inc.query(term);
  const oracleResult = oracle.query(term);
  if (stableStringify(incResult) !== stableStringify(oracleResult)) {
    throw new Error(
      `${label} term=${term}: 增量 ${stableStringify(incResult)} vs 全量 ${stableStringify(oracleResult)}`,
    );
  }
  return incResult;
};

const alive = new Set();
for (let step = 0; step < STEP_COUNT; step += 1) {
  const roll = rng();
  if (roll < 0.6 || alive.size === 0) {
    const docId = pick(DOC_IDS);
    const text = randomText();
    inc.upsert(docId, text);
    oracle.upsert(docId, text);
    alive.add(docId);
  } else if (roll < 0.8) {
    const docId = pick([...alive]);
    inc.remove(docId);
    oracle.remove(docId);
    alive.delete(docId);
  } else {
    // query 步：先证 query 不 push opLog，再比对结果。
    const before = incOps.length;
    for (let i = 0; i < 2; i += 1) {
      const term = rng() < 0.5 ? pick(VOCAB) : "zzz";
      const hit = assertQueryAgrees(term, `step ${step} query`);
      if (hit.length > 0 && hit === inc.query(term)) {
        throw new Error(`step ${step}: query 应每次返回新数组`);
      }
    }
    if (incOps.length !== before) throw new Error(`step ${step}: query 不得 push opLog`);
    continue;
  }
  // 变更步后：抽样 5 个词比对增量 vs 全量。
  for (let i = 0; i < 5; i += 1) {
    assertQueryAgrees(rng() < 0.8 ? pick(VOCAB) : "zzz", `step ${step}`);
  }
}

// 终态：全词表 + 未知词逐一对比。
for (const term of [...VOCAB, "zzz", "w"]) {
  assertQueryAgrees(term, "final");
}

// op 计数上界：增量必须严格小于全量重建的一半。
if (incOps.length === 0) throw new Error("增量实现没有产生任何 opLog 事件");
if (oracleOps.length === 0) throw new Error("oracle 没有产生任何 opLog 事件");
if (!(incOps.length < oracleOps.length)) {
  throw new Error(`增量 op 计数应小于全量：增量 ${incOps.length} vs 全量 ${oracleOps.length}`);
}
if (!(incOps.length * 2 < oracleOps.length)) {
  throw new Error(
    `增量 op 计数应严格小于全量一半：增量 ${incOps.length} vs 全量一半 ${oracleOps.length / 2}`,
  );
}

console.log(`incremental-index ok (inc=${incOps.length} ops, full=${oracleOps.length} ops)`);
