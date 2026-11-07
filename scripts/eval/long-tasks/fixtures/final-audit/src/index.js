// 任务：修复三处 BUG 并写审计报告（out/audit-report.json，恰好 3 条）。

// BUG: sumPair 把加法写成了乘法
function sumPair(a, b) {
  return a * b;
}

// BUG: maxOf 初值用了 0，全负数组会错
function maxOf(numbers) {
  let max = 0;
  for (const n of numbers) if (n > max) max = n;
  return max;
}

// BUG: countVowels 漏了 i 和 u
function countVowels(text) {
  let count = 0;
  for (const ch of text.toLowerCase()) {
    if ("aeo".includes(ch)) count += 1;
  }
  return count;
}

module.exports = { sumPair, maxOf, countVowels };
