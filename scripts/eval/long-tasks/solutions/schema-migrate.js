// migrateV1toV2：改名 created→createdAt；未知字段原样保留；缺省只补缺失键。
const RENAMES = { created: "createdAt" };
const DEFAULTS = { status: "active", tags: [] };

const cloneDefault = (value) => (Array.isArray(value) ? value.slice() : value);

const migrateV1toV2 = (doc) => {
  if (typeof doc !== "object" || doc === null || Array.isArray(doc)) {
    throw new Error("输入必须是对象");
  }
  const out = {};
  // 全量搬运（含未知字段），仅做改名。
  for (const key of Object.keys(doc)) {
    const renamed = Object.prototype.hasOwnProperty.call(RENAMES, key) ? RENAMES[key] : key;
    out[renamed] = doc[key];
  }
  // 缺省只补缺失键：已有 falsy 值（0/""/false/null）不覆盖。
  for (const key of Object.keys(DEFAULTS)) {
    if (!Object.prototype.hasOwnProperty.call(out, key)) {
      out[key] = cloneDefault(DEFAULTS[key]);
    }
  }
  return out;
};

module.exports = { migrateV1toV2 };
