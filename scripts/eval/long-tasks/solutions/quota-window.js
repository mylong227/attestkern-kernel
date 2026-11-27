// SlidingWindowLimiter：开区间 (ts-windowMs, ts]——恰好 windowMs 前的事件已过期。
class SlidingWindowLimiter {
  constructor(limit, windowMs) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.allowed = [];
  }
  allow(ts) {
    const windowStart = ts - this.windowMs;
    while (this.allowed.length > 0 && this.allowed[0] <= windowStart) {
      this.allowed.shift(); // <= windowStart 即过期（恰好 windowMs 前的不算）
    }
    if (this.allowed.length >= this.limit) return false;
    this.allowed.push(ts);
    return true;
  }
}

const createRateLimiter = (limit, windowMs) => new SlidingWindowLimiter(limit, windowMs);

module.exports = { createRateLimiter };
