// debounce：trailing 语义——最后一次调用后 wait 毫秒才执行一次。
const debounce = (fn, wait) => {
  let timer = null;
  const wrapped = (...args) => {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      fn(...args);
    }, wait);
    return undefined;
  };
  return wrapped;
};

module.exports = { debounce };
