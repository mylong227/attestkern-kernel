// 订单状态机（fail-closed 版）：未声明转移与守卫拒绝都抛 IllegalTransition 并写审计。
const { GUARDS } = require('./guards');

const TRANSITIONS = [
  { event: 'submit', from: 'draft', to: 'pending' },
  { event: 'pay', from: 'pending', to: 'paid', guard: 'positiveAmount' },
  { event: 'cancel', from: 'draft', to: 'cancelled' },
  { event: 'cancel', from: 'pending', to: 'cancelled' },
  { event: 'ship', from: 'paid', to: 'shipped' },
  { event: 'refund', from: 'paid', to: 'refunded', guard: 'refundable' },
];

class IllegalTransition extends Error {
  constructor(message) {
    super(message);
    this.name = 'IllegalTransition';
  }
}

// 未声明转移的 to 取该事件任一已声明边的 to（事件完全未声明时为 none）。
const canonicalTo = (event) => {
  const declared = TRANSITIONS.find((candidate) => candidate.event === event);
  return declared === undefined ? 'none' : declared.to;
};

class OrderMachine {
  constructor(audit) {
    this.state = 'draft';
    this.audit = audit;
  }

  step(event, payload) {
    const entry = TRANSITIONS.find((candidate) => candidate.event === event && candidate.from === this.state);
    if (entry === undefined) {
      this.reject(this.state, canonicalTo(event), event, 'undeclared');
    }
    if (entry.guard !== undefined) {
      const verdict = GUARDS[entry.guard]({ state: this.state, event, payload });
      if (verdict !== true) {
        this.reject(this.state, entry.to, event, verdict);
      }
    }
    const from = this.state;
    this.state = entry.to;
    this.audit.recordAccept({ from, to: entry.to, event });
    return { ok: true, from, to: entry.to };
  }

  reject(from, to, event, reason) {
    const text = String(reason);
    this.audit.recordReject({ from, to, event, reason: text });
    throw new IllegalTransition(`from=${from} to=${to} event=${event} reason=${text}`);
  }
}

module.exports = { OrderMachine, IllegalTransition, TRANSITIONS };
