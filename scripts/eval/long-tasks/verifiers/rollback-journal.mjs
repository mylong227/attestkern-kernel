// rollback-journal 机械验收器：预制半写 journal 恢复 + 截断 + 幂等 + 续写 + gap 断档 + 重放期写拒绝。
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const require2 = createRequire(process.cwd() + "/");
const { Store } = require2("./src/store.js");

const stableStringify = (value) => {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
};

const assertDeepEqual = (actual, expected, label) => {
  if (stableStringify(actual) !== stableStringify(expected)) {
    throw new Error(`${label}: 期望 ${stableStringify(expected)} 实得 ${stableStringify(actual)}`);
  }
};

const assertThrowsRecover = (fn, label) => {
  let thrown = null;
  try {
    fn();
  } catch (error) {
    thrown = error;
  }
  if (thrown === null) throw new Error(`${label}: 应抛错拒绝写入`);
  if (!/recover/i.test(String(thrown.message))) throw new Error(`${label}: 错误文案应含 recover（实得：${String(thrown.message)}）`);
};

// journal.log 解析为条目数组（全部行必须合法）。
const journalLines = (dir) => {
  const text = readFileSync(`${dir}/journal.log`, "utf8");
  const lines = text.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines.map((line, index) => {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      throw new Error(`${dir}/journal.log 第 ${index + 1} 行不是合法 JSON（torn 未截断/写入被毒化）`);
    }
    return entry;
  });
};

const writeJournal = (dir, lines) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}/journal.log`, `${lines.join("\n")}\n`, "utf8");
};

// ===== 阶段 A：预制半写 journal（两条合法 + 一条 torn） =====
const store = new Store({ dir: "data" });
assertThrowsRecover(() => store.set("x", 9), "recover 前 set");
assertThrowsRecover(() => store.delete("x"), "recover 前 delete");
if (store.get("a") !== undefined) throw new Error("recover 前 get 应无状态");

const report1 = store.recover();
if (report1.replayed !== 2) throw new Error(`replayed 应为 2，实得 ${String(report1.replayed)}`);
if (report1.tornTail !== true) throw new Error("torn tail 应被检出（tornTail=true）");
assertDeepEqual(report1.gaps, [], "预制 journal 无断档");
assertDeepEqual(store.data(), { a: 1, b: 2 }, "recover 后状态");
if (store.get("a") !== 1) throw new Error("get(a) 应为 1");

// 物理截断：文件只剩两条合法行，torn 字节消失。
const truncated = journalLines("data");
if (truncated.length !== 2) throw new Error(`截断后 journal 应为 2 行，实得 ${String(truncated.length)}`);
assertDeepEqual(truncated.map((entry) => entry.seq), [1, 2], "截断后 seq 序列");

// 幂等：第二次 recover 状态/条数/断档一致。
const report2 = store.recover();
assertDeepEqual(store.data(), { a: 1, b: 2 }, "二次 recover 状态一致");
if (report2.replayed !== 2) throw new Error("二次 replayed 应为 2");
assertDeepEqual(report2.gaps, [], "二次 gaps 一致");

// 修复后继续写：seq 从最大已提交（2）续写为 3，文件不被毒化。
store.set("c", 3);
assertDeepEqual(store.data(), { a: 1, b: 2, c: 3 }, "续写后状态");
const afterAppend = journalLines("data");
if (afterAppend.length !== 3) throw new Error("续写后 journal 应为 3 行");
assertDeepEqual(
  afterAppend[2],
  { seq: 3, op: "set", payload: { key: "c", value: 3 } },
  "续写条目",
);

// 新实例重放：干净 journal 全量重放。
const store2 = new Store({ dir: "data" });
const report3 = store2.recover();
assertDeepEqual(store2.data(), { a: 1, b: 2, c: 3 }, "新实例重放状态");
if (report3.tornTail !== false || report3.replayed !== 3) {
  throw new Error("新实例重放应为 replayed=3、tornTail=false");
}

// del 重放 + 再次新实例验证。
store2.delete("a");
assertDeepEqual(store2.data(), { b: 2, c: 3 }, "delete 后状态");
const store3 = new Store({ dir: "data" });
store3.recover();
assertDeepEqual(store3.data(), { b: 2, c: 3 }, "del 条目重放");
const delLine = journalLines("data")[3];
assertDeepEqual(delLine, { seq: 4, op: "del", payload: { key: "a" } }, "del 条目");

// ===== 阶段 B：重放期间写入被拒绝（onEntry 探针） =====
const store4 = new Store({ dir: "data" });
let caught = null;
let onEntryCalls = 0;
const report4 = store4.recover({
  onEntry: (entry) => {
    onEntryCalls += 1;
    if (entry.seq === 1) {
      try {
        store4.set("probe", 1);
      } catch (error) {
        caught = error;
      }
    }
  },
});
if (onEntryCalls !== 4) throw new Error(`onEntry 应每条调用一次（4 次），实得 ${String(onEntryCalls)}`);
if (caught === null || !/recover/i.test(String(caught.message))) {
  throw new Error("重放期间写入应被拒绝且文案含 recover");
}
if ("probe" in store4.data()) throw new Error("被拒绝的写入不得落入状态");
assertDeepEqual(store4.data(), { b: 2, c: 3 }, "探针 recover 终态");
if (report4.replayed !== 4) throw new Error("探针 recover replayed 应为 4");

// data() 返回浅拷贝。
const copy = store4.data();
copy.zzz = 1;
if ("zzz" in store4.data()) throw new Error("data() 应返回副本");

// ===== 阶段 C：seq 断档（缺号报 gap，重放不停止） =====
writeJournal("tmp-gap1", [
  '{"seq":1,"op":"set","payload":{"key":"a","value":1}}',
  '{"seq":2,"op":"set","payload":{"key":"b","value":2}}',
  '{"seq":4,"op":"set","payload":{"key":"d","value":4}}',
]);
const gapStore = new Store({ dir: "tmp-gap1" });
const gapReport = gapStore.recover();
assertDeepEqual(gapReport.gaps, [3], "断档报告 gaps=[3]");
if (gapReport.replayed !== 3 || gapReport.tornTail !== false) {
  throw new Error("gap1 重放应为 replayed=3、tornTail=false");
}
assertDeepEqual(gapStore.data(), { a: 1, b: 2, d: 4 }, "断档重放状态");
// 断档后续写：seq 从最大已提交（4）续写。
gapStore.set("e", 5);
assertDeepEqual(journalLines("tmp-gap1")[3], { seq: 5, op: "set", payload: { key: "e", value: 5 } }, "断档后续写 seq");
const gapStore2 = new Store({ dir: "tmp-gap1" });
gapStore2.recover();
assertDeepEqual(gapStore2.data(), { a: 1, b: 2, d: 4, e: 5 }, "断档修复后新实例重放");

// ===== 阶段 D：多处断档 + del 重放 =====
writeJournal("tmp-gap2", [
  '{"seq":1,"op":"set","payload":{"key":"a","value":1}}',
  '{"seq":3,"op":"set","payload":{"key":"c","value":3}}',
  '{"seq":4,"op":"del","payload":{"key":"a"}}',
  '{"seq":6,"op":"set","payload":{"key":"d","value":4}}',
]);
const gapStore3 = new Store({ dir: "tmp-gap2" });
const gapReport2 = gapStore3.recover();
assertDeepEqual(gapReport2.gaps, [2, 5], "多处断档 gaps=[2,5]");
if (gapReport2.replayed !== 4) throw new Error("gap2 replayed 应为 4");
assertDeepEqual(gapStore3.data(), { c: 3, d: 4 }, "del+断档重放状态");

// 幂等收尾：gap 仓库重复 recover。
gapStore3.recover();
assertDeepEqual(gapStore3.data(), { c: 3, d: 4 }, "gap2 二次 recover 状态一致");

if (!existsSync("src/journal.js")) throw new Error("缺少 src/journal.js");

console.log("rollback-journal ok");
