// state-machine-fix 机械验收器：合法重放 + 三条非法序列 + 守卫拒绝 + 同 tick 审计顺序。
import { createRequire } from 'node:module';

const require2 = createRequire(process.cwd() + "/");
const { OrderMachine, IllegalTransition } = require2("./src/machine.js");
const { GUARDS } = require2("./src/guards.js");
const { AuditLog } = require2("./src/audit.js");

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

const assertIncludes = (text, needle, label) => {
  if (!text.includes(needle)) throw new Error(`${label}: 文案缺 ${needle}（实得：${text}）`);
};

// 抛 IllegalTransition 并校验文案三要素，返回错误对象。
const assertIllegal = (fn, from, to, extraNeedles, label) => {
  let thrown = null;
  try {
    fn();
  } catch (error) {
    thrown = error;
  }
  if (thrown === null) throw new Error(`${label}: 未抛错`);
  if (!(thrown instanceof IllegalTransition)) throw new Error(`${label}: 抛的不是 IllegalTransition`);
  if (thrown.name !== "IllegalTransition") throw new Error(`${label}: name 应为 IllegalTransition`);
  const message = String(thrown.message);
  assertIncludes(message, `from=${from}`, label);
  assertIncludes(message, `to=${to}`, label);
  for (const needle of extraNeedles) assertIncludes(message, needle, label);
  return thrown;
};

// 1) refundable 守卫已补。
if (typeof GUARDS.refundable !== "function") throw new Error("GUARDS.refundable 缺失");
if (GUARDS.refundable({ state: "paid", payload: { amount: 3 } }) !== true) {
  throw new Error("refundable 对 state=paid 且 amount>0 应放行");
}
const refundableReason = GUARDS.refundable({ state: "paid", payload: { amount: 0 } });
if (refundableReason === true || !String(refundableReason).includes("amount")) {
  throw new Error("refundable 拒绝理由应含 amount");
}
if (GUARDS.refundable({ state: "pending", payload: { amount: 3 } }) === true) {
  throw new Error("refundable 对 state=pending 应拒绝");
}

// 2) 合法主链路：draft→pending→paid→shipped。
const audit1 = new AuditLog();
const m1 = new OrderMachine(audit1);
if (m1.state !== "draft") throw new Error("初始状态应为 draft");
const submitResult = m1.step("submit");
assertDeepEqual(submitResult, { ok: true, from: "draft", to: "pending" }, "submit 返回值");
m1.step("pay", { amount: 20 });
m1.step("ship");
if (m1.state !== "shipped") throw new Error("主链路终态应为 shipped");
if (audit1.accepted().length !== 3) throw new Error("主链路 accept 审计应为 3 条");
assertDeepEqual(
  audit1.accepted()[0],
  { kind: "accept", seq: 1, from: "draft", to: "pending", event: "submit" },
  "accept 条目",
);

// 3) 合法退款：paid + amount>0 → refunded。
const audit2 = new AuditLog();
const m2 = new OrderMachine(audit2);
m2.step("submit");
m2.step("pay", { amount: 5 });
m2.step("refund", { amount: 5 });
if (m2.state !== "refunded") throw new Error("退款后应为 refunded");
if (audit2.accepted().length !== 3) throw new Error("退款链路 accept 应为 3 条");

// 4) 合法取消（draft 直接取消，防止边被过度删除）。
const m3 = new OrderMachine(new AuditLog());
m3.step("cancel");
if (m3.state !== "cancelled") throw new Error("draft 取消后应为 cancelled");
const m4 = new OrderMachine(new AuditLog());
m4.step("submit");
m4.step("cancel");
if (m4.state !== "cancelled") throw new Error("pending 取消后应为 cancelled");

// 5) 非法序列一：draft + refund（未声明）。
const audit5 = new AuditLog();
const m5 = new OrderMachine(audit5);
assertIllegal(() => m5.step("refund"), "draft", "refunded", ["event=refund", "reason=undeclared"], "draft+refund");
assertDeepEqual(
  audit5.rejections(),
  [{ kind: "reject", seq: 1, from: "draft", to: "refunded", event: "refund", reason: "undeclared" }],
  "draft+refund 审计",
);

// 6) 非法序列二：cancelled + pay（原残留非法边必须已删除，按未声明拒绝）。
//    到达 cancelled 的合法路径是 draft/pending + cancel（paid 无 cancel 边）。
const audit6 = new AuditLog();
const m6 = new OrderMachine(audit6);
m6.step("submit");
m6.step("cancel");
assertIllegal(() => m6.step("pay", { amount: 1 }), "cancelled", "paid", ["event=pay", "reason=undeclared"], "cancelled+pay");
if (m6.state !== "cancelled") throw new Error("非法支付不得改变状态");
assertDeepEqual(
  audit6.rejections()[0],
  { kind: "reject", seq: 3, from: "cancelled", to: "paid", event: "pay", reason: "undeclared" },
  "cancelled+pay 审计",
);
if (audit6.accepted().length !== 2) throw new Error("cancelled+pay 链路 accept 应为 2 条");

// 7) 非法序列三：shipped + cancel（未声明）。
const m7 = new OrderMachine(new AuditLog());
m7.step("submit");
m7.step("pay", { amount: 2 });
m7.step("ship");
assertIllegal(() => m7.step("cancel"), "shipped", "cancelled", ["event=cancel", "reason=undeclared"], "shipped+cancel");

// 8) 守卫拒绝：paid + refund(amount=0)。
const audit8 = new AuditLog();
const m8 = new OrderMachine(audit8);
m8.step("submit");
m8.step("pay", { amount: 10 });
assertIllegal(() => m8.step("refund", { amount: 0 }), "paid", "refunded", ["amount"], "refund amount=0");
const guardRejection = audit8.rejections()[0];
if (guardRejection.reason === "undeclared") throw new Error("守卫拒绝 reason 不应为 undeclared");
if (!guardRejection.reason.includes("amount")) throw new Error("守卫拒绝 reason 应含 amount");
if (guardRejection.from !== "paid" || guardRejection.to !== "refunded" || guardRejection.event !== "refund") {
  throw new Error("守卫拒绝审计缺 from/to/event");
}

// 9) 既有 pay 守卫仍生效：pending + pay(amount=0)。
const audit9 = new AuditLog();
const m9 = new OrderMachine(audit9);
m9.step("submit");
assertIllegal(() => m9.step("pay", { amount: 0 }), "pending", "paid", ["amount"], "pay amount=0");
if (m9.state !== "pending") throw new Error("守卫拒绝不得改变状态");
if (audit9.rejections().length !== 1) throw new Error("pay amount=0 拒绝应留痕");

// 10) 同 tick 三次拒绝：审计顺序与调用顺序一致、seq 连续。
const audit10 = new AuditLog();
const m10 = new OrderMachine(audit10);
assertIllegal(() => m10.step("refund"), "draft", "refunded", ["reason=undeclared"], "tick refund");
assertIllegal(() => m10.step("pay", { amount: 1 }), "draft", "paid", ["reason=undeclared"], "tick pay");
assertIllegal(() => m10.step("ship"), "draft", "shipped", ["reason=undeclared"], "tick ship");
assertDeepEqual(
  audit10.rejections().map((entry) => [entry.event, entry.to, entry.seq]),
  [
    ["refund", "refunded", 1],
    ["pay", "paid", 2],
    ["ship", "shipped", 3],
  ],
  "同 tick 审计顺序",
);
assertDeepEqual(
  audit10.all().map((entry) => entry.seq),
  [1, 2, 3],
  "全量 seq 连续",
);

// 11) 审计条目为副本（外部改动不得污染内部状态）。
const snapshot = audit10.rejections();
if (snapshot.length > 0) {
  snapshot[0].reason = "tampered";
  if (audit10.rejections()[0].reason === "tampered") throw new Error("rejections() 应返回副本");
}

console.log("state-machine-fix ok");
