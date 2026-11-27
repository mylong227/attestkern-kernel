// 根 barrel（任务：改为合并 packages/strings 与 packages/numbers，不再 require packages/util）。
module.exports = {
  ...require('./packages/util'),
  banner: require('./packages/cli/main').banner,
  renderStats: require('./packages/web/render').renderStats,
};
