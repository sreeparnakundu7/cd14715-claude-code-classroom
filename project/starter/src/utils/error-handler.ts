/**
 * Custom error class for review operations
 */
export class ReviewError extends Error {
  constructor(
    message: string,
    public code: string,
    public metadata?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'ReviewError';
    Error.captureStackTrace(this, ReviewError);
  }
}

/**
 * Error codes for the review system
 */
export const ErrorCodes = {
  // Configuration errors
  MISSING_API_KEY: 'MISSING_API_KEY',
  MISSING_GITHUB_TOKEN: 'MISSING_GITHUB_TOKEN',
  INVALID_CONFIG: 'INVALID_CONFIG',

  // GitHub errors
  PR_NOT_FOUND: 'PR_NOT_FOUND',
  FILE_NOT_FOUND: 'FILE_NOT_FOUND',
  GITHUB_API_ERROR: 'GITHUB_API_ERROR',
  RATE_LIMITED: 'RATE_LIMITED',

  // Agent errors
  AGENT_TIMEOUT: 'AGENT_TIMEOUT',
  AGENT_FAILED: 'AGENT_FAILED',
  STRUCTURED_OUTPUT_FAILED: 'STRUCTURED_OUTPUT_FAILED',

  // General errors
  RETRY_EXHAUSTED: 'RETRY_EXHAUSTED',
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  UNKNOWN_ERROR: 'UNKNOWN_ERROR'
} as const;

export type ErrorCode = typeof ErrorCodes[keyof typeof ErrorCodes];

/** Promise-based sleep */
const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Retry utility with exponential backoff
 *
 * Algorithm:
 * 1. Try to execute the function
 * 2. If it succeeds, return the result
 * 3. If it fails and retries remain:
 *    - Calculate backoff delay: delayMs * 2^(attempt - 1)
 *    - Add jitter (random 0-100ms) to prevent thundering herd
 *    - Wait for the calculated duration
 *    - Retry
 * 4. If all retries exhausted, throw ReviewError with RETRY_EXHAUSTED code
 *
 * @param fn - Async function to retry
 * @param maxRetries - Maximum number of attempts (default: 3)
 * @param delayMs - Base delay in milliseconds (default: 1000)
 * @param shouldRetry - Optional: return false to fail fast on non-retryable errors
 * @returns The result of the successful function execution
 * @throws ReviewError with RETRY_EXHAUSTED code if all retries fail
 */
export async function withRetry<T>(
  fn: () => Promise<T>,
  maxRetries: number = 3,
  delayMs: number = 1000,
  shouldRetry: (error: unknown) => boolean = () => true
): Promise<T> {
  const attempts = Math.max(1, Math.floor(maxRetries));
  let lastError: unknown;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;

      // Non-retryable errors (e.g. bad config) are rethrown immediately
      if (!shouldRetry(error)) {
        throw error;
      }

      if (attempt < attempts) {
        const backoff = delayMs * Math.pow(2, attempt - 1); // 1x, 2x, 4x ...
        const jitter = Math.random() * 100;                 // 0-100ms
        const wait = backoff + jitter;
        console.warn(
          `Attempt ${attempt}/${attempts} failed: ${formatError(error)}. Retrying in ${Math.round(wait)}ms...`
        );
        await sleep(wait);
      }
    }
  }

  throw new ReviewError(
    `Operation failed after ${attempts} attempt(s): ${formatError(lastError)}`,
    ErrorCodes.RETRY_EXHAUSTED,
    { attempts, lastError: formatError(lastError) }
  );
}

/**
 * Wrap an async function with timeout
 *
 * Races the provided function against a timeout. Whichever completes first wins.
 *
 * @param fn - Async function to wrap
 * @param timeoutMs - Timeout in milliseconds
 * @param errorMessage - Custom error message
 * @returns The result of the function if it completes before timeout
 * @throws ReviewError with AGENT_TIMEOUT code if timeout is reached
 */
export async function withTimeout<T>(
  fn: () => Promise<T>,
  timeoutMs: number,
  errorMessage: string = 'Operation timed out'
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;

  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new ReviewError(errorMessage, ErrorCodes.AGENT_TIMEOUT, { timeoutMs }));
    }, timeoutMs);
  });

  try {
    return await Promise.race([fn(), timeoutPromise]);
  } finally {
    // Always clear the timer so it doesn't keep the process alive
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Errors that should NOT be retried (retrying cannot fix them)
 */
export function isRetryableError(error: unknown): boolean {
  if (!isReviewError(error)) return true;
  const permanent: string[] = [
    ErrorCodes.MISSING_API_KEY,
    ErrorCodes.MISSING_GITHUB_TOKEN,
    ErrorCodes.INVALID_CONFIG,
    ErrorCodes.PR_NOT_FOUND,
    ErrorCodes.VALIDATION_FAILED
  ];
  return !permanent.includes(error.code);
}

/**
 * Check if an error is a ReviewError
 */
export function isReviewError(error: unknown): error is ReviewError {
  return error instanceof ReviewError;
}

/**
 * Format error for logging/display
 */
export function formatError(error: unknown): string {
  if (isReviewError(error)) {
    return `[${error.code}] ${error.message}`;
  }
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}
