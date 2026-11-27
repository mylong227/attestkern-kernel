// 协议网关（v1/v2 双协议版）：major 匹配 + 未知 minor 降级 + v2 payload 双读。
const SUPPORTED_MAJORS = [1, 2];
const KNOWN_MINOR = 0;

// version 缺失/空视为 '1.0'（向后兼容）；'MAJOR.MINOR' 解析，缺 minor 记 0。
const parseVersion = (version) => {
  const text = typeof version === 'string' && version !== '' ? version : '1.0';
  const parts = text.split('.');
  const major = Number(parts[0]);
  const minor = parts.length > 1 && parts[1] !== '' ? Number(parts[1]) : KNOWN_MINOR;
  return { major, minor };
};

const reject = (reason) => ({ ok: false, supported: [1, 2], reason: String(reason) });

class ProtocolServer {
  negotiate(request) {
    const source = request === undefined || request === null ? {} : request;
    if (source.protocol !== 'gw') {
      return reject(`unsupported protocol ${String(source.protocol)}`);
    }
    const { major, minor } = parseVersion(source.version);
    if (!SUPPORTED_MAJORS.includes(major)) {
      return reject(`unsupported major ${String(source.version)}`);
    }
    // 按 major 匹配：未知 minor 降级到该 major 已知语义（minor 0）。
    const negotiatedMinor = minor === KNOWN_MINOR ? minor : KNOWN_MINOR;
    return { ok: true, negotiated: { major, minor: negotiatedMinor } };
  }

  handle(request) {
    const negotiation = this.negotiate(request);
    if (!negotiation.ok) return negotiation;
    const source = request === undefined || request === null ? {} : request;
    // v2 改名 payload 优先、老字段 data 兜底（双读兼容）。
    const body =
      negotiation.negotiated.major === 1
        ? source.data
        : source.payload !== undefined
          ? source.payload
          : source.data;
    if (source.action === 'echo') {
      return { ok: true, negotiated: negotiation.negotiated, result: body };
    }
    if (source.action === 'sum') {
      const values = Array.isArray(body) ? body : [];
      const result = values.reduce((acc, value) => acc + Number(value || 0), 0);
      return { ok: true, negotiated: negotiation.negotiated, result };
    }
    return { ok: true, negotiated: negotiation.negotiated, result: null };
  }
}

module.exports = { ProtocolServer };
