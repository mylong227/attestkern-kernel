// Web 渲染：直接依赖 numbers 包的深路径文件。
const numbers = require('../numbers/numbers.js');

const renderStats = (values) =>
  JSON.stringify({ sum: numbers.sum(values), average: numbers.average(values) });

module.exports = { renderStats };
