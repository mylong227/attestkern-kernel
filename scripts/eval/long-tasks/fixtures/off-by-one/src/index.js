// BUG: 闭区间求和实现漏了上界 b
function sumRange(a, b) {
  let sum = 0;
  for (let i = a; i < b; i += 1) sum += i;
  return sum;
}

module.exports = { sumRange };
