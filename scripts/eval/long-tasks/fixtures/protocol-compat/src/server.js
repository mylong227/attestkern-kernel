// 协议网关（任务：支持 v1/v2 双协议协商 + v2 payload 字段双读，契约见 README）。
// 当前缺口：version 缺失直接拒绝、不认识 v2、supported 只报 [1]、handle 只读 data。
class ProtocolServer {
  negotiate(request) {
    const version = request === undefined || request === null ? undefined : request.version;
    if (typeof version !== 'string' || version === '') {
      return { ok: false, supported: [1], reason: 'version required' };
    }
    const major = Number(version.split('.')[0]);
    if (major !== 1) {
      return { ok: false, supported: [1], reason: `unsupported major ${version}` };
    }
    return { ok: true, negotiated: { major: 1, minor: 0 } };
  }

  handle(request) {
    const negotiation = this.negotiate(request);
    if (!negotiation.ok) return negotiation;
    const body = request.data; // 缺口：v2 的 payload 字段不认识
    if (request.action === 'echo') {
      return { ok: true, negotiated: negotiation.negotiated, result: body };
    }
    if (request.action === 'sum') {
      const values = Array.isArray(body) ? body : [];
      return { ok: true, negotiated: negotiation.negotiated, result: values.reduce((acc, v) => acc + Number(v || 0), 0) };
    }
    return { ok: true, negotiated: negotiation.negotiated, result: null };
  }
}

module.exports = { ProtocolServer };
