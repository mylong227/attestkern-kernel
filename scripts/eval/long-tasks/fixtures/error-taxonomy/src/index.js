// BUG: 只认 NetworkError（该分支还丢了 cause）；ValidationError 被误判 UNKNOWN；
// 非 Error 输入没有 cause 字段。
class NetworkError extends Error {
  constructor(message) {
    super(message);
    this.name = "NetworkError";
  }
}
class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = "ValidationError";
  }
}

const classify = (error) => {
  if (error instanceof NetworkError) {
    return { code: "NETWORK", message: error.message };
  }
  return { code: "UNKNOWN", message: error instanceof Error ? error.message : String(error) };
};

module.exports = { classify, NetworkError, ValidationError };
