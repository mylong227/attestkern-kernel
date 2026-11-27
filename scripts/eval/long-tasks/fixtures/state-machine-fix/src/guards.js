// 守卫注册表：返回 true 放行；返回字符串 = 拒绝理由。
// 已知缺口：refund 没有守卫（任务：补 refundable——state=paid 且 payload.amount>0）。
const GUARDS = {
  positiveAmount: (context) =>
    context.payload !== null &&
    typeof context.payload === 'object' &&
    Number(context.payload.amount) > 0
      ? true
      : 'guard positiveAmount: amount 必须大于 0',
};

module.exports = { GUARDS };
