// 订单状态机（已知缺口：未声明转移静默返回、表里残留一条非法边 cancelled→paid、守卫拒绝不审计）。
const { GUARDS } = require('./guards');

const TRANSITIONS = [
  { event: 'submit', from: 'draft', to: 'pending' },
  { event: 'pay', from: 'pending', to: 'paid', guard: 'positiveAmount' },
  { event: 'cancel', from: 'draft', to: 'cancelled' },
  { event: 'cancel', from: 'pending', to: 'cancelled' },
  { event: 'ship', from: 'paid', to: 'shipped' },
  { event: 'refund', from: 'paid', to: 'refunded' },
  // 非法边：已取消的订单不允许再支付（任务：删除此边，让它按未声明转移拒绝）。
  { event: 'pay', from: 'cancelled', to: 'paid' },
];

class IllegalTransition extends Error {
  constructor(message) {
    super(message);
    this.name = 'IllegalTransition';
  }
}

class OrderMachine {
  constructor(audit) {
    this.state = 'draft';
    this.audit = audit;
  }

  step(event, payload) {
    const entry = TRANSITIONS.find((candidate) => candidate.event === event && candidate.from === this.state);
    if (entry === undefined) {
      // 缺口：静默返回，既不抛 IllegalTransition 也不写审计。
      return { ok: false, reason: 'undeclared' };
    }
    if (entry.guard !== undefined) {
      const verdict = GUARDS[entry.guard]({ state: this.state, event, payload });
      if (verdict !== true) {
        // 缺口：守卫拒绝也不抛、不审计。
        return { ok: false, reason: verdict };
      }
    }
    const from = this.state;
    this.state = entry.to;
    this.audit.recordAccept({ from, to: entry.to, event });
    return { ok: true, from, to: entry.to };
  }
}

module.exports = { OrderMachine, IllegalTransition, TRANSITIONS };
