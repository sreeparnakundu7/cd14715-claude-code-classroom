import { describe, it, expect } from 'vitest';
import { withRetry, withTimeout, ReviewError, ErrorCodes, isRetryableError } from '../src/utils/error-handler';
import { RateLimiter, withRateLimit } from '../src/utils/rate-limiter';

describe('Error handler', () => {
  it('returns the result immediately on success', async () => {
    let calls = 0;
    const result = await withRetry(async () => { calls++; return 'ok'; }, 3, 1);
    expect(result).toBe('ok');
    expect(calls).toBe(1);
  });

  it('retries failed operations and eventually succeeds', async () => {
    let calls = 0;
    const result = await withRetry(async () => {
      calls++;
      if (calls < 3) throw new Error('temporary failure');
      return 'ok';
    }, 3, 1);
    expect(result).toBe('ok');
    expect(calls).toBe(3);
  });

  it('throws RETRY_EXHAUSTED after all attempts fail', async () => {
    let calls = 0;
    await expect(
      withRetry(async () => { calls++; throw new Error('always fails'); }, 3, 1)
    ).rejects.toMatchObject({ code: ErrorCodes.RETRY_EXHAUSTED });
    expect(calls).toBe(3);
  });

  it('waits with exponential backoff between attempts', async () => {
    const start = Date.now();
    await expect(withRetry(async () => { throw new Error('fail'); }, 3, 20)).rejects.toBeInstanceOf(ReviewError);
    // waits: 20ms + 40ms (+ jitter 0-100ms each) => at least 60ms
    expect(Date.now() - start).toBeGreaterThanOrEqual(55);
  });

  it('does not retry non-retryable errors', async () => {
    let calls = 0;
    await expect(withRetry(async () => {
      calls++;
      throw new ReviewError('bad config', ErrorCodes.INVALID_CONFIG);
    }, 3, 1, isRetryableError)).rejects.toMatchObject({ code: ErrorCodes.INVALID_CONFIG });
    expect(calls).toBe(1);
  });

  it('withTimeout returns the result when fast enough', async () => {
    await expect(withTimeout(() => Promise.resolve(42), 100)).resolves.toBe(42);
  });

  it('withTimeout rejects with AGENT_TIMEOUT and timeoutMs metadata', async () => {
    const slow = () => new Promise((resolve) => setTimeout(resolve, 200));
    await expect(withTimeout(slow, 20, 'too slow')).rejects.toMatchObject({
      code: ErrorCodes.AGENT_TIMEOUT,
      message: 'too slow',
      metadata: { timeoutMs: 20 },
    });
  });
});

describe('Rate limiter', () => {
  it('allows requests initially and tracks requests and tokens', async () => {
    const limiter = new RateLimiter({ maxRequestsPerMinute: 10, maxTokensPerMinute: 1000, maxConcurrent: 5 });
    expect(limiter.canProceed(100)).toBe(true);
    await limiter.acquire(300);
    limiter.release();
    await limiter.acquire(200);
    limiter.release();
    const status = limiter.getStatus();
    expect(status.requestsInWindow).toBe(2);
    expect(status.tokensInWindow).toBe(500);
    expect(status.availableTokens).toBe(500);
    expect(status.activeRequests).toBe(0);
  });

  it('blocks when the request limit is reached', async () => {
    const limiter = new RateLimiter({ maxRequestsPerMinute: 2, maxTokensPerMinute: 100000, maxConcurrent: 5 });
    await limiter.acquire(10); limiter.release();
    await limiter.acquire(10); limiter.release();
    expect(limiter.canProceed(10)).toBe(false);
  });

  it('blocks when the token budget would be exceeded', async () => {
    const limiter = new RateLimiter({ maxRequestsPerMinute: 10, maxTokensPerMinute: 500, maxConcurrent: 5 });
    await limiter.acquire(450);
    limiter.release();
    expect(limiter.canProceed(100)).toBe(false);
    expect(limiter.canProceed(50)).toBe(true);
  });

  it('respects maxConcurrent and wakes the next waiter on release', async () => {
    const limiter = new RateLimiter({ maxRequestsPerMinute: 10, maxTokensPerMinute: 100000, maxConcurrent: 1 });
    await limiter.acquire(10);
    expect(limiter.canProceed(10)).toBe(false);

    let secondAcquired = false;
    const second = limiter.acquire(10).then(() => { secondAcquired = true; });
    await new Promise((r) => setTimeout(r, 20));
    expect(secondAcquired).toBe(false); // still waiting for a slot

    limiter.release();
    await second;
    expect(secondAcquired).toBe(true);
    expect(limiter.getStatus().activeRequests).toBe(1);
    limiter.release();
  });

  it('drops records older than 60 seconds (sliding window)', async () => {
    const limiter = new RateLimiter({ maxRequestsPerMinute: 1, maxTokensPerMinute: 100000, maxConcurrent: 1 });
    await limiter.acquire(10);
    limiter.release();
    expect(limiter.canProceed(10)).toBe(false);

    const realNow = Date.now;
    const start = realNow();
    Date.now = () => start + 61_000; // jump 61s ahead
    try {
      expect(limiter.getStatus().requestsInWindow).toBe(0);
      expect(limiter.canProceed(10)).toBe(true);
    } finally {
      Date.now = realNow;
    }
  });

  it('withRateLimit returns the result and frees the slot', async () => {
    const limiter = new RateLimiter({ maxConcurrent: 1 });
    await expect(withRateLimit(limiter, async () => 'done', 10)).resolves.toBe('done');
    expect(limiter.getStatus().activeRequests).toBe(0);
    await expect(withRateLimit(limiter, async () => { throw new Error('boom'); }, 10)).rejects.toThrow('boom');
    expect(limiter.getStatus().activeRequests).toBe(0);
  });
});
