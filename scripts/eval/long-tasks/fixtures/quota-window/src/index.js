// BUG: 固定窗口——按 Math.floor(ts / windowMs) 分桶，窗口边界两侧可放过双倍配额。
class FixedWindowLimiter {
  constructor(limit, windowMs) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.buckets = new Map();
  }
  allow(ts) {
    const bucket = Math.floor(ts / this.windowMs);
    const used = this.buckets.get(bucket) ?? 0;
    if (used >= this.limit) return false;
    this.buckets.set(bucket, used + 1);
    return true;
  }
}

const createRateLimiter = (limit, windowMs) => new FixedWindowLimiter(limit, windowMs);

module.exports = { createRateLimiter };
