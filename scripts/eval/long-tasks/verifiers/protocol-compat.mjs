// protocol-compat 机械验收器：7 种握手矩阵 + 数据面（v1/v2/双读/优先级/拒绝透传）。
import { createRequire } from 'node:module';

const require2 = createRequire(process.cwd() + "/");
const { ProtocolServer } = require2("./src/server.js");

const server = new ProtocolServer();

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

const assertReject = (request, label) => {
  const response = server.negotiate(request);
  if (response.ok !== false) throw new Error(`${label}: 应拒绝，实得 ${stableStringify(response)}`);
  assertDeepEqual(response.supported, [1, 2], `${label} supported`);
  if (typeof response.reason !== "string" || response.reason.length === 0) {
    throw new Error(`${label}: reason 应为非空字符串`);
  }
};

const assertAccept = (request, major, minor, label) => {
  const response = server.negotiate(request);
  assertDeepEqual(response, { ok: true, negotiated: { major, minor } }, label);
};

// 7 种握手矩阵。
assertAccept({ protocol: "gw", version: "1.0" }, 1, 0, "握手1 v1.0");
assertAccept({ protocol: "gw" }, 1, 0, "握手2 缺 version 默认 v1");
assertAccept({ protocol: "gw", version: "2.0" }, 2, 0, "握手3 v2.0");
assertAccept({ protocol: "gw", version: "2.1" }, 2, 0, "握手4 v2.1 minor 降级");
assertReject({ protocol: "gw", version: "3.0" }, "握手5 v3.0");
assertReject({ protocol: "gw", version: "0.9" }, "握手6 v0.9");
assertReject({ protocol: "mqtt", version: "2.0" }, "握手7 未知 protocol");
// 空串 version 与缺 version 同语义。
assertAccept({ protocol: "gw", version: "" }, 1, 0, "空 version 默认 v1");

// 数据面：v1 读 data。
assertDeepEqual(
  server.handle({ protocol: "gw", version: "1.0", action: "echo", data: { x: 1 } }),
  { ok: true, negotiated: { major: 1, minor: 0 }, result: { x: 1 } },
  "v1 echo",
);

// 数据面：v2 读 payload（改名后字段）。
assertDeepEqual(
  server.handle({ protocol: "gw", version: "2.0", action: "echo", payload: { y: 2 } }),
  { ok: true, negotiated: { major: 2, minor: 0 }, result: { y: 2 } },
  "v2 echo payload",
);

// 数据面：v2 双读——只带老字段 data 也认。
assertDeepEqual(
  server.handle({ protocol: "gw", version: "2.0", action: "echo", data: { z: 3 } }),
  { ok: true, negotiated: { major: 2, minor: 0 }, result: { z: 3 } },
  "v2 双读 data 兜底",
);

// 数据面：v2 字段都在时 payload 优先。
assertDeepEqual(
  server.handle({ protocol: "gw", version: "2.0", action: "echo", payload: { p: 1 }, data: { d: 2 } }),
  { ok: true, negotiated: { major: 2, minor: 0 }, result: { p: 1 } },
  "v2 payload 优先",
);

// 数据面：v2.1 请求降级到 v2.0 语义仍可用。
assertDeepEqual(
  server.handle({ protocol: "gw", version: "2.1", action: "sum", payload: [1, 2, 3] }),
  { ok: true, negotiated: { major: 2, minor: 0 }, result: 6 },
  "v2.1 sum",
);

// 数据面：v1 sum + 缺 version 的老客户端。
assertDeepEqual(
  server.handle({ protocol: "gw", version: "1.0", action: "sum", data: [4, 5] }),
  { ok: true, negotiated: { major: 1, minor: 0 }, result: 9 },
  "v1 sum",
);
assertDeepEqual(
  server.handle({ protocol: "gw", action: "echo", data: { k: 1 } }),
  { ok: true, negotiated: { major: 1, minor: 0 }, result: { k: 1 } },
  "缺 version handle",
);

// 数据面：未知 major 拒绝透传 + 未知 action + 非数组 sum。
const rejectedV3 = server.handle({ protocol: "gw", version: "3.0", action: "echo" });
if (rejectedV3.ok !== false || stableStringify(rejectedV3.supported) !== "[1,2]") {
  throw new Error("v3 handle 应拒绝且 supported=[1,2]");
}
if (typeof rejectedV3.reason !== "string" || rejectedV3.reason.length === 0) {
  throw new Error("v3 handle 拒绝 reason 应为非空字符串");
}
const rejectedV9 = server.handle({ protocol: "gw", version: "9.9", action: "echo" });
if (rejectedV9.ok !== false || stableStringify(rejectedV9.supported) !== "[1,2]") {
  throw new Error("v9.9 handle 应拒绝且 supported=[1,2]");
}
assertDeepEqual(
  server.handle({ protocol: "gw", version: "2.0", action: "other", payload: { q: 1 } }).result,
  null,
  "未知 action result=null",
);
assertDeepEqual(
  server.handle({ protocol: "gw", version: "2.0", action: "sum", payload: { a: 1 } }).result,
  0,
  "非数组 sum=0",
);

console.log("protocol-compat ok");
