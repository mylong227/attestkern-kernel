// 审计日志（已知缺口：recordReject 是空操作——拒绝没有留痕）。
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
    // TODO(bug): 拒绝未记录。任务要求每次拒绝都同步留痕 {kind:'reject',seq,from,to,event,reason}。
    void info;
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
