// Web 渲染（任务：改为直接 require('../numbers/numbers.js)，不再经 packages/util）。
const numbers = require('../util/numbers.js');

const renderStats = (values) =>
  JSON.stringify({ sum: numbers.sum(values), average: numbers.average(values) });

module.exports = { renderStats };
