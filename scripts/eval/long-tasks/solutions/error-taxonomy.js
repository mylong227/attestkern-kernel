// classify(error)：机读 code + 非空 message + 原值 cause。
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

const messageOf = (error) => {
  if (error instanceof Error) return error.message !== "" ? error.message : error.name;
  if (typeof error === "string") return error !== "" ? error : "(空字符串)";
  const text = String(error);
  return text !== "" ? text : "(未知错误值)";
};

const classify = (error) => {
  let code = "UNKNOWN";
  if (error instanceof NetworkError) code = "NETWORK";
  else if (error instanceof ValidationError) code = "VALIDATION";
  const cause =
    error instanceof Error && "cause" in error ? error.cause : error;
  return { code, message: messageOf(error), cause };
};

module.exports = { classify, NetworkError, ValidationError };
