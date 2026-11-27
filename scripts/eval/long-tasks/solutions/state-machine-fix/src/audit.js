// 审计日志：接受与拒绝都同步留痕，seq 对全部条目连续递增。
class AuditLog {
  constructor() {
    this.entries = [];
    this.nextSeq = 1;
  }

  recordAccept(info) {
    this.entries.push({
      kind: 'accept',
      seq: this.nextSeq,
      from: info.from,
      to: info.to,
      event: info.event,
    });
    this.nextSeq += 1;
  }

  recordReject(info) {
    this.entries.push({
      kind: 'reject',
      seq: this.nextSeq,
      from: info.from,
      to: info.to,
      event: info.event,
      reason: String(info.reason),
    });
    this.nextSeq += 1;
  }

  rejections() {
    return this.entries.filter((entry) => entry.kind === 'reject').map((entry) => ({ ...entry }));
  }

  accepted() {
    return this.entries.filter((entry) => entry.kind === 'accept').map((entry) => ({ ...entry }));
  }

  all() {
    return this.entries.map((entry) => ({ ...entry }));
  }
}

module.exports = { AuditLog };
