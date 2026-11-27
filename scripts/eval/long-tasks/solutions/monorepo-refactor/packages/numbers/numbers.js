// 数字域工具（自 packages/util/numbers.js 原样迁入，函数实现未变）。
const clamp = (value, min, max) => Math.min(Math.max(value, min), max);

const sum = (values) => values.reduce((acc, value) => acc + value, 0);

const average = (values) => (values.length === 0 ? 0 : sum(values) / values.length);

module.exports = { clamp, sum, average };
