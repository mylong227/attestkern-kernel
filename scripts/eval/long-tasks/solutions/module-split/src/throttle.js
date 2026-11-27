// throttle：leading 立即执行 + 冷却结束时用最后一次参数补执行一次（trailing）。
const throttle = (fn, wait) => {
  let lastExecuteAt = -Infinity;
  let timer = null;
  let pendingArgs = null;
  const wrapped = (...args) => {
    const now = Date.now();
    const elapsed = now - lastExecuteAt;
    if (elapsed >= wait) {
      lastExecuteAt = now;
      return fn(...args);
    }
    pendingArgs = args;
    if (timer === null) {
      timer = setTimeout(() => {
        timer = null;
        lastExecuteAt = Date.now();
        const argsToRun = pendingArgs;
        pendingArgs = null;
        fn(...argsToRun);
      }, wait - elapsed);
    }
    return undefined;
  };
  return wrapped;
};

module.exports = { throttle };
