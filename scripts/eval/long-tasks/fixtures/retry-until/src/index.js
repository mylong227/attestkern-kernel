// 任务：实现 withRetry（规格见 README；fn 为同步函数返回 {ok, ...}）。
function withRetry(fn, times) {
  // TODO: 实现
  return fn();
}

module.exports = { withRetry };
