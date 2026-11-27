// 字符串域工具（任务：原样迁往 packages/strings/stringkit.js，函数实现不得改变）。
const capitalize = (value) => {
  const text = String(value);
  if (text.length === 0) return '';
  return text[0].toUpperCase() + text.slice(1);
};

const shout = (value) => `${String(value).toUpperCase()}!`;

const truncate = (value, max) => String(value).slice(0, max);

module.exports = { capitalize, shout, truncate };
