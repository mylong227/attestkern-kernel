// flattenTree：点路径表；数组/null 是叶子；DFS 序；环抛错（祖先链检测）。
const isPlainObject = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const flattenTree = (obj) => {
  const out = {};
  const walk = (node, prefix, ancestors) => {
    if (ancestors.has(node)) {
      throw new Error("检测到环：" + (prefix === "" ? "(根)" : prefix));
    }
    const nextAncestors = new Set(ancestors);
    nextAncestors.add(node);
    for (const key of Object.keys(node)) {
      const value = node[key];
      const path = prefix === "" ? key : prefix + "." + key;
      if (isPlainObject(value)) {
        walk(value, path, nextAncestors);
      } else {
        out[path] = value; // 数组与 null 落到这里：整体作为叶子
      }
    }
  };
  if (!isPlainObject(obj)) throw new Error("输入必须是普通对象");
  walk(obj, "", new Set());
  return out;
};

module.exports = { flattenTree };
