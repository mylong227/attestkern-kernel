// 单体工具库（历史遗留）：三个工具挤在一个文件里，且各有一处已知 bug。
// 请按 README.md 拆分成 src/throttle.js / src/debounce.js / src/memoize.js，
// src/index.js 改为 re-export 门面，并按 README 语义修正。

// bug：冷却期内的调用被直接丢弃（缺 trailing 补执行）。
const throttle = (fn, wait) => {
  let lastExecuteAt = -Infinity;
  return (...args) => {
    const now = Date.now();
    if (now - lastExecuteAt >= wait) {
      lastExecuteAt = now;
      return fn(...args);
    }
    return undefined;
  };
};

// bug：leading 语义（第一次调用立即执行，之后只重置计时器），应为 trailing。
const debounce = (fn, wait) => {
  let timer = null;
  return (...args) => {
    if (timer === null) {
      fn(...args);
    }
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
    }, wait);
    return undefined;
  };
};

// bug：缓存键是 String(firstArg)，对象键会撞车（[object Object]），0 与 "0" 也不分。
const memoize = (fn) => {
  const cache = new Map();
  return (...args) => {
    const key = String(args[0]);
    if (!cache.has(key)) {
      cache.set(key, fn(...args));
    }
    return cache.get(key);
  };
};

module.exports = { throttle, debounce, memoize };
