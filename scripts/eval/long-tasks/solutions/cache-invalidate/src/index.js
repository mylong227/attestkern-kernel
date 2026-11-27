// 门面：Store 是任务主体，KeyValueCache 是其读缓存。
module.exports = {
  Store: require('./store.js').Store,
  KeyValueCache: require('./cache.js').KeyValueCache,
};
