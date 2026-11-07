// 任务：新增异步门面 computeAsync（内部复用同步版），同步版标 @deprecated。
function compute(n) {
  if (n < 0) throw new Error("n 不得为负");
  return n * 2 + 1;
}

// TODO: 实现 computeAsync

module.exports = { compute };
