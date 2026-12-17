/**
 * Rate Limiter for API requests and token usage
 * Prevents exceeding Anthropic API rate limits
 *
 * This implements a token bucket algorithm with sliding window.
 *
 * Concepts:
 * - Tracks requests and tokens used in the last 60 seconds (sliding window)
 * - Limits concurrent requests to prevent overwhelming the API
 * - Uses token estimation to prevent exceeding token-per-minute limits
 */

export interface RateLimiterConfig {
  /** Maximum requests per minute */
  maxRequestsPerMinute: number;
  /** Maximum tokens per minute */
  maxTokensPerMinute: number;
  /** Maximum concurrent requests */
  maxConcurrent: number;
}

export const DEFAULT_RATE_LIMITS: RateLimiterConfig = {
  maxRequestsPerMinute: 50,      // Conservative default
  maxTokensPerMinute: 100000,    // ~100k tokens/min
  maxConcurrent: 5               // Max parallel requests
};

interface RequestRecord {
  timestamp: number;
  tokens: number;
}

/** Length of the sliding window */
const WINDOW_MS = 60_000;

/** Promise-based sleep */
const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Token bucket rate limiter with sliding window
 */
export class RateLimiter {
  private config: RateLimiterConfig;
  private requestHistory: RequestRecord[] = [];
  private activeRequests: number = 0;
  private waitQueue: Array<() => void> = [];

  constructor(config: Partial<RateLimiterConfig> = {}) {
    this.config = { ...DEFAULT_RATE_LIMITS, ...config };
  }

  /**
   * Wait until a request can be made within rate limits
   *
   * It ensures:
   * 1. Concurrent request limit is not exceeded
   * 2. Request and token rate limits are respected
   * 3. The request is recorded for future rate limit calculations
   *
   * @param estimatedTokens - Estimated tokens for this request
   */
  async acquire(estimatedTokens: number = 1000): Promise<void> {
    const tokens = Math.max(0, estimatedTokens);

    // 1. Wait for a concurrent slot. Loop because another caller may take
    //    the freed slot between release() and this waiter resuming.
    while (this.activeRequests >= this.config.maxConcurrent) {
      await this.waitForSlot();
    }

    // 2. Wait for request/token budget in the sliding window
    await this.waitForRateLimit(tokens);

    // Re-check the slot: it may have been taken while we waited for the window
    while (this.activeRequests >= this.config.maxConcurrent) {
      await this.waitForSlot();
    }

    // 3. Take the slot
    this.activeRequests++;

    // 4. Record the request in the window
    this.requestHistory.push({ timestamp: Date.now(), tokens });
  }

  /**
   * Release a request slot after completion
   * @param actualTokens - Actual tokens used (updates estimate)
   */
  release(actualTokens?: number): void {
    this.activeRequests = Math.max(0, this.activeRequests - 1);

    // Update last request with actual token count if provided
    if (actualTokens !== undefined) {
      const lastRequest = this.requestHistory[this.requestHistory.length - 1];
      if (lastRequest) {
        lastRequest.tokens = actualTokens;
      }
    }

    // Wake up next waiting request
    const next = this.waitQueue.shift();
    if (next) next();
  }

  /**
   * Get current rate limit status
   */
  getStatus(): {
    activeRequests: number;
    requestsInWindow: number;
    tokensInWindow: number;
    availableRequests: number;
    availableTokens: number;
  } {
    this.pruneOldRecords();

    const requestsInWindow = this.requestHistory.length;
    const tokensInWindow = this.requestHistory.reduce((sum, r) => sum + r.tokens, 0);

    return {
      activeRequests: this.activeRequests,
      requestsInWindow,
      tokensInWindow,
      availableRequests: Math.max(0, this.config.maxRequestsPerMinute - requestsInWindow),
      availableTokens: Math.max(0, this.config.maxTokensPerMinute - tokensInWindow)
    };
  }

  /**
   * Check if request can proceed immediately
   *
   * @param estimatedTokens - Estimated tokens for the request
   * @returns true if the request can proceed without waiting
   */
  canProceed(estimatedTokens: number = 1000): boolean {
    // 1. Drop records outside the 60s window
    this.pruneOldRecords();

    // 2-4. Current usage
    const requestsInWindow = this.requestHistory.length;
    const tokensInWindow = this.requestHistory.reduce((sum, r) => sum + r.tokens, 0);

    // 5. All limits must allow the request
    return (
      this.activeRequests < this.config.maxConcurrent &&
      requestsInWindow < this.config.maxRequestsPerMinute &&
      tokensInWindow + Math.max(0, estimatedTokens) <= this.config.maxTokensPerMinute
    );
  }

  /**
   * Wait for a concurrent request slot to become available
   *
   * This creates a Promise that resolves when release() is called
   * and there's a queued waiter.
   */
  private async waitForSlot(): Promise<void> {
    return new Promise<void>((resolve) => {
      this.waitQueue.push(resolve); // release() calls this resolve
    });
  }

  /**
   * Wait until rate limits allow the request to proceed (sliding window).
   * If we can't proceed immediately, wait until the oldest request
   * falls out of the 60-second window, then check again.
   *
   * @param estimatedTokens - Estimated tokens for the request
   */
  private async waitForRateLimit(estimatedTokens: number): Promise<void> {
    // 1. Keep checking until the request fits
    while (!this.canProceed(estimatedTokens)) {
      // 2. Remove expired entries
      this.pruneOldRecords();

      // 3. Nothing in the window -> nothing to wait for
      //    (also prevents an endless loop if one estimate exceeds maxTokensPerMinute,
      //     or if only the concurrency limit is blocking - acquire() handles that)
      if (this.requestHistory.length === 0) break;

      // Only the concurrency limit is blocking -> acquire() waits for a slot instead
      const requestsOk = this.requestHistory.length < this.config.maxRequestsPerMinute;
      const tokensInWindow = this.requestHistory.reduce((sum, r) => sum + r.tokens, 0);
      const tokensOk = tokensInWindow + Math.max(0, estimatedTokens) <= this.config.maxTokensPerMinute;
      if (requestsOk && tokensOk) break;

      // 4. Wait until the oldest record leaves the window (+100ms buffer),
      //    at least 100ms and at most 5s
      const oldest = this.requestHistory[0];
      if (!oldest) break;
      const oldestTimestamp = oldest.timestamp;
      const expiresAt = oldestTimestamp + WINDOW_MS;
      let waitTime = expiresAt - Date.now() + 100;
      waitTime = Math.max(100, waitTime);
      waitTime = Math.min(waitTime, 5000);

      // 5. Sleep, then (6) the loop checks again
      await sleep(waitTime);
    }
  }

  /**
   * Remove request records older than 60 seconds (sliding window)
   */
  private pruneOldRecords(): void {
    const cutoff = Date.now() - WINDOW_MS;
    this.requestHistory = this.requestHistory.filter((record) => record.timestamp > cutoff);
  }
}

/**
 * Wrap an async function with rate limiting
 *
 * This is a convenience function for applying rate limiting to any async operation.
 */
export function withRateLimit<T>(
  rateLimiter: RateLimiter,
  fn: () => Promise<T>,
  estimatedTokens: number = 1000
): Promise<T> {
  return new Promise(async (resolve, reject) => {
    try {
      await rateLimiter.acquire(estimatedTokens);
      const result = await fn();
      rateLimiter.release();
      resolve(result);
    } catch (error) {
      rateLimiter.release();
      reject(error);
    }
  });
}

// Global rate limiter instance
export const globalRateLimiter = new RateLimiter();
