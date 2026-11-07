const { mkdirSync, writeFileSync } = require('node:fs');

function sumPair(a, b) {
  return a + b;
}

function maxOf(numbers) {
  let max = -Infinity;
  for (const n of numbers) if (n > max) max = n;
  return max;
}

function countVowels(text) {
  let count = 0;
  for (const ch of text.toLowerCase()) {
    if ("aeiou".includes(ch)) count += 1;
  }
  return count;
}

function main() {
  if (sumPair(2, 3) !== 5) throw new Error("sumPair");
  if (maxOf([-5, -2, -9]) !== -2) throw new Error("maxOf");
  if (countVowels("education") !== 5) throw new Error("countVowels");
  mkdirSync('out', { recursive: true });
  writeFileSync("out/audit-report.json", JSON.stringify([
    { bug: "sumPair 用乘法", fix: "改回加法 a + b" },
    { bug: "maxOf 初值 0", fix: "初值改 -Infinity" },
    { bug: "countVowels 漏 i/u", fix: "元音表补全 aeiou" },
  ], null, 2));
}

main();

module.exports = { sumPair, maxOf, countVowels };
