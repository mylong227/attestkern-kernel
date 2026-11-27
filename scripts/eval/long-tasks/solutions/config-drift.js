// deepMerge：普通对象递归合并（override 优先）；数组/标量整体替换；undefined 跳过。
const isPlainObject = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

const deepMerge = (base, override) => {
  const safeBase = isPlainObject(base) ? base : {};
  const safeOverride = isPlainObject(override) ? override : {};
  const out = {};
  const keys = new Set([...Object.keys(safeBase), ...Object.keys(safeOverride)]);
  for (const key of keys) {
    const baseValue = safeBase[key];
    const overrideValue = safeOverride[key];
    if (overrideValue === undefined) {
      // override 缺席（或显式 undefined）：保留 base 侧。
      if (hasOwn(safeBase, key)) {
        out[key] = isPlainObject(baseValue) ? deepMerge(baseValue, {}) : baseValue;
      }
      continue;
    }
    if (isPlainObject(baseValue) && isPlainObject(overrideValue)) {
      out[key] = deepMerge(baseValue, overrideValue);
      continue;
    }
    // 数组 / 标量 / null / false / 0 / ""：整体替换，不递归。
    out[key] = overrideValue;
  }
  return out;
};

module.exports = { deepMerge };
