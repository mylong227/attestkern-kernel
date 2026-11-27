// 数字域工具（任务：原样迁往 packages/numbers/numbers.js，函数实现不得改变）。
const clamp = (value, min, max) => Math.min(Math.max(value, min), max);

const sum = (values) => values.reduce((acc, value) => acc + value, 0);

const average = (values) => (values.length === 0 ? 0 : sum(values) / values.length);

module.exports = { clamp, sum, average };
