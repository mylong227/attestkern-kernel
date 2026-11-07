// BUG: 嵌套数组被直接引用，不是拷贝
function deepClone(value) {
  if (Array.isArray(value)) return value;
  if (value !== null && typeof value === "object") {
    const out = {};
    for (const [key, item] of Object.entries(value)) out[key] = deepClone(item);
    return out;
  }
  return value;
}

module.exports = { deepClone };
