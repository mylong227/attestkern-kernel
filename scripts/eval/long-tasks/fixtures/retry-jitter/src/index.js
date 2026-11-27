// BUG: 无退避（失败立即重试）、Math.random 抖动（不可复现）、用尽后抛 generic 新错误。
const retryWithBackoff = async (fn, options) => {
  const maxAttempts = options.maxAttempts;
  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
  throw new Error("max attempts reached: " + String(lastError));
};

module.exports = { retryWithBackoff };
