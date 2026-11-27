// 根 barrel：合并两个新包的全部导出，不再经旧 util 路径。
module.exports = {
  ...require('./packages/strings'),
  ...require('./packages/numbers'),
  banner: require('./packages/cli/main').banner,
  renderStats: require('./packages/web/render').renderStats,
};
