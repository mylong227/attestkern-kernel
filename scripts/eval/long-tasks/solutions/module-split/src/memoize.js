// memoize：按首参缓存，缓存键 = JSON.stringify(首参)。
const memoize = (fn) => {
  const cache = new Map();
  const wrapped = (...args) => {
    const key = JSON.stringify(args[0]);
    if (!cache.has(key)) {
      cache.set(key, fn(...args));
    }
    return cache.get(key);
  };
  return wrapped;
};

module.exports = { memoize };
