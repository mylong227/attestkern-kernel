// BUG: split 切行 + split(',') 切列 + 全文归一 —— 引号里的逗号/换行/\r\n 全被破坏。
const parseCsv = (text) => {
  if (text === "") return [];
  return text
    .replace(/\r\n/gu, "\n")
    .split("\n")
    .map((line) => line.split(","));
};

module.exports = { parseCsv };
