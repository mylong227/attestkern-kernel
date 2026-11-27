// mulberry32：32 位种子 → () => [0,1) 的确定性伪随机流。
const mulberry32 = (seed) => {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// retryWithBackoff：指数退避 + 种子化抖动；用尽后抛最后一次原始错误。
const retryWithBackoff = async (fn, options) => {
  const maxAttempts = options.maxAttempts;
  const baseDelayMs = options.baseDelayMs;
  const nextJitter = mulberry32(options.seed);
  const sleep = typeof options.sleep === "function" ? options.sleep : defaultSleep;
  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (attempt === maxAttempts) break;
      const retryIndex = attempt; // 第 retryIndex 次重试
      const delay = baseDelayMs * Math.pow(2, retryIndex - 1) * (1 + nextJitter());
      await sleep(delay);
    }
  }
  throw lastError;
};

module.exports = { retryWithBackoff, mulberry32 };
