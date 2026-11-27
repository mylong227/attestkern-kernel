// re-export 门面：不在此处重复实现，与子模块导出同一函数引用。
module.exports = {
  throttle: require('./throttle.js').throttle,
  debounce: require('./debounce.js').debounce,
  memoize: require('./memoize.js').memoize,
};
