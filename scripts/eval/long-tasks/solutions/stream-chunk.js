// countTopLevelKeys：跨块流式状态机——任何切分位置结果一致。
const countTopLevelKeys = (chunks) => {
  let depth = 0;
  let inString = false;
  let escaped = false;
  let lastSignificant = "";
  let keys = 0;
  for (const chunk of chunks) {
    for (const ch of chunk) {
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === "\\") {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
          lastSignificant = '"';
        }
        continue;
      }
      if (ch === '"') {
        inString = true;
        // 顶层键：深度 1 且紧跟 { 或 , （值字符串跟在 : 或 } 后，不算）
        if (depth === 1 && (lastSignificant === "{" || lastSignificant === ",")) {
          keys += 1;
        }
        continue;
      }
      if (ch === "{" || ch === "[") {
        depth += 1;
        lastSignificant = ch;
        continue;
      }
      if (ch === "}" || ch === "]") {
        depth -= 1;
        lastSignificant = ch;
        continue;
      }
      if (ch !== " " && ch !== "\t" && ch !== "\n" && ch !== "\r") {
        lastSignificant = ch;
      }
    }
  }
  return keys;
};

module.exports = { countTopLevelKeys };
