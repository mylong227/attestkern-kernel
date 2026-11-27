// 守卫注册表：返回 true 放行；返回字符串 = 拒绝理由。
const GUARDS = {
  positiveAmount: (context) =>
    context.payload !== null &&
    typeof context.payload === 'object' &&
    Number(context.payload.amount) > 0
      ? true
      : 'guard positiveAmount: amount 必须大于 0',

  refundable: (context) =>
    context.state === 'paid' &&
    context.payload !== null &&
    typeof context.payload === 'object' &&
    Number(context.payload.amount) > 0
      ? true
      : 'guard refundable: 需要 state=paid 且 amount>0',
};

module.exports = { GUARDS };
