import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/**
 * Tests for CodeReviewOrchestrator
 *
 * The Claude Agent SDK `query` function is mocked, so these tests make no API
 * calls and start no MCP servers. A fast rate limiter avoids delays.
 * The real-PR integration test lives in tests/integration.test.ts.
 */

// Mock the SDK before the orchestrator is imported
const { queryMock } = vi.hoisted(() => ({ queryMock: vi.fn() }));
vi.mock('@anthropic-ai/claude-agent-sdk', () => ({ query: queryMock }));

import { CodeReviewOrchestrator } from '../src/orchestrator';
import { ReviewReportSchema } from '../src/types/report-types';
import { RateLimiter } from '../src/utils/rate-limiter';
import { ErrorCodes } from '../src/utils/error-handler';
import { sample, type AnyZod } from './helpers/sample';

const MODEL = 'claude-sonnet-4-5-20250929';
const OWNER = 'udacity';
const REPO = 'cd14715-simple-todo-app';
const AGENT_NAMES = ['code-quality-analyzer', 'test-coverage-analyzer', 'refactoring-suggester'];

/** A report that satisfies ReviewReportSchema, built from the schema itself */
const VALID_REPORT = sample(ReviewReportSchema as unknown as AnyZod);

// ---------- fake SDK message stream ----------
type Msg = Record<string, unknown>;

function stream(messages: Msg[]): AsyncGenerator<Msg> {
  return (async function* () {
    for (const m of messages) yield m;
  })();
}

const initMsg: Msg = {
  type: 'system',
  subtype: 'init',
  mcp_servers: [
    { name: 'github', status: 'connected' },
    { name: 'eslint', status: 'connected' },
  ],
};

const githubCall: Msg = {
  type: 'assistant',
  message: {
    content: [{
      type: 'tool_use', id: 'gh1', name: 'mcp__github__get_pull_request_files',
      input: { owner: OWNER, repo: REPO, pull_number: 2 },
    }],
  },
};

/** One assistant message with three Task calls = parallel spawn */
const spawn = (names: string[] = AGENT_NAMES): Msg => ({
  type: 'assistant',
  message: {
    content: names.map((name, i) => ({
      type: 'tool_use', id: `task${i}`, name: 'Task',
      input: { subagent_type: name, description: `Run ${name}`, prompt: 'Analyze the PR files' },
    })),
  },
});

const success = (structured_output: unknown, result = ''): Msg => ({
  type: 'result', subtype: 'success', structured_output, result, num_turns: 12, total_cost_usd: 0.12,
});

const happyPath = (output: unknown = VALID_REPORT): Msg[] => [initMsg, githubCall, spawn(), success(output)];

// ---------- helpers ----------
/** Rate limiter with huge limits so tests never wait */
const fastLimiter = () =>
  new RateLimiter({ maxRequestsPerMinute: 1000, maxTokensPerMinute: 10_000_000, maxConcurrent: 10 });

const makeOrchestrator = (opts: Record<string, unknown> = {}) =>
  new CodeReviewOrchestrator({ maxAttempts: 1, rateLimiter: fastLimiter(), ...opts });

/** The single argument passed to query({ prompt, options }) */
const lastQueryCall = () => queryMock.mock.calls[queryMock.mock.calls.length - 1][0] as {
  prompt: string;
  options: Record<string, any>;
};

let logSpy: ReturnType<typeof vi.spyOn>;
let warnSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.stubEnv('ANTHROPIC_MODEL', MODEL);
  vi.stubEnv('MAX_TURNS', '');
  vi.stubEnv('REVIEW_TIMEOUT_MS', '');
  queryMock.mockReset();
  queryMock.mockImplementation(() => stream(happyPath()));
  logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
  warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('CodeReviewOrchestrator', () => {
  it('test fixture is a valid ReviewReport', () => {
    expect(ReviewReportSchema.safeParse(VALID_REPORT).success).toBe(true);
  });

  describe('Configuration', () => {
    it('should initialize with default options', () => {
      const config = new CodeReviewOrchestrator().getConfig();
      expect(config.model).toBe(MODEL); // read from process.env.ANTHROPIC_MODEL
      expect(config.maxTurns).toBe(60);
      expect(config.maxAttempts).toBe(2);
      expect(config.timeoutMs).toBeGreaterThan(0);
      expect(config.rateLimitStatus.activeRequests).toBe(0);
    });

    it('should throw INVALID_CONFIG when ANTHROPIC_MODEL is missing', () => {
      vi.stubEnv('ANTHROPIC_MODEL', '');
      expect(() => new CodeReviewOrchestrator()).toThrow(
        expect.objectContaining({ code: ErrorCodes.INVALID_CONFIG }),
      );
    });

    it('should accept custom rate limit configuration', () => {
      const orchestrator = new CodeReviewOrchestrator({
        rateLimits: { maxRequestsPerMinute: 5, maxTokensPerMinute: 20000, maxConcurrent: 2 },
      });
      const status = orchestrator.getConfig().rateLimitStatus;
      expect(status.availableRequests).toBe(5);
      expect(status.availableTokens).toBe(20000);
    });

    it('should use a provided rate limiter and release it afterwards', async () => {
      const limiter = fastLimiter();
      const acquireSpy = vi.spyOn(limiter, 'acquire');
      await makeOrchestrator({ rateLimiter: limiter }).reviewPullRequest(OWNER, REPO, 2);
      expect(acquireSpy).toHaveBeenCalledTimes(1);
      expect(limiter.getStatus().activeRequests).toBe(0);
    });
  });

  describe('reviewPullRequest', () => {
    it('should fetch PR files from GitHub MCP', async () => {
      await makeOrchestrator().reviewPullRequest(OWNER, REPO, 2);

      expect(queryMock).toHaveBeenCalledTimes(1);
      const { prompt, options } = lastQueryCall();

      // Prompt tells the agent which PR to fetch and with which MCP tool
      expect(prompt).toContain(`${OWNER}/${REPO}`);
      expect(prompt).toContain('#2');
      expect(prompt).toMatch(/get_pull_request|pull_request_read/);

      // GitHub + ESLint MCP servers configured, GitHub PR tools allowed
      expect(Object.keys(options.mcpServers)).toEqual(expect.arrayContaining(['github', 'eslint']));
      expect(
        options.allowedTools.some((t: string) => /^mcp__github__(get_pull_request_files|pull_request_read)$/.test(t)),
      ).toBe(true);

      // The GitHub tool call from the stream was observed
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('mcp__github__get_pull_request_files'));
    });

    it('should reject invalid input without calling the SDK', async () => {
      await expect(makeOrchestrator().reviewPullRequest('', REPO, 1)).rejects.toMatchObject({
        code: ErrorCodes.VALIDATION_FAILED,
      });
      await expect(makeOrchestrator().reviewPullRequest(OWNER, REPO, 0)).rejects.toMatchObject({
        code: ErrorCodes.VALIDATION_FAILED,
      });
      expect(queryMock).not.toHaveBeenCalled();
    });

    it('should spawn all 3 subagents in parallel', async () => {
      await makeOrchestrator().reviewPullRequest(OWNER, REPO, 2);
      const { prompt, options } = lastQueryCall();

      // Task tool enables subagent spawning
      expect(options.allowedTools).toContain('Task');

      // All three subagents registered, each inheriting the model and using Skills
      expect(Object.keys(options.agents).sort()).toEqual([...AGENT_NAMES].sort());
      for (const name of AGENT_NAMES) {
        expect(options.agents[name].model).toBe('inherit');
        expect(options.agents[name].tools).toContain('Skill');
        // Explicit invocation language in the orchestrator prompt
        expect(prompt).toContain(`Use the ${name} agent`);
        // Spawn observed in the message stream
        expect(logSpy).toHaveBeenCalledWith(expect.stringContaining(`spawned subagent: ${name}`));
      }
      expect(prompt).toMatch(/parallel/i);
      expect(warnSpy).not.toHaveBeenCalledWith(expect.stringContaining('not spawned'));
    });

    it('should continue gracefully and warn if a subagent is not spawned', async () => {
      queryMock.mockImplementation(() =>
        stream([initMsg, githubCall, spawn(AGENT_NAMES.slice(0, 2)), success(VALID_REPORT)]),
      );
      const report = await makeOrchestrator().reviewPullRequest(OWNER, REPO, 2);
      expect(report).toBeDefined();
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('refactoring-suggester'));
    });

    it('should aggregate results into ReviewReport', async () => {
      const report = await makeOrchestrator().reviewPullRequest(OWNER, REPO, 2);
      expect(report).toEqual(ReviewReportSchema.parse(VALID_REPORT));

      // Structured output requested with a JSON schema generated from Zod
      const { options } = lastQueryCall();
      expect(options.outputFormat.type).toBe('json_schema');
      expect(options.outputFormat.schema.type).toBe('object');
      expect(options.model).toBe(MODEL);
    });

    it('should fall back to JSON in the text result when structured_output is missing', async () => {
      const text = 'Here is the report:\n```json\n' + JSON.stringify(VALID_REPORT) + '\n```';
      queryMock.mockImplementation(() => stream([initMsg, spawn(), success(undefined, text)]));
      const report = await makeOrchestrator().reviewPullRequest(OWNER, REPO, 2);
      expect(report).toEqual(ReviewReportSchema.parse(VALID_REPORT));
    });

    it('should validate output with Zod schema', async () => {
      queryMock.mockImplementation(() => stream([initMsg, spawn(), success({ not: 'a review report' })]));
      await expect(makeOrchestrator().reviewPullRequest(OWNER, REPO, 2)).rejects.toThrow(/schema validation/);
    });

    it('should fail with a clear error when the agent run fails', async () => {
      queryMock.mockImplementation(() =>
        stream([initMsg, { type: 'result', subtype: 'error_max_turns', errors: ['too many turns'] }]),
      );
      await expect(makeOrchestrator().reviewPullRequest(OWNER, REPO, 2)).rejects.toMatchObject({
        code: ErrorCodes.RETRY_EXHAUSTED,
        message: expect.stringContaining('error_max_turns'),
      });
    });

    it('should retry after a failed attempt and then succeed', async () => {
      queryMock
        .mockImplementationOnce(() => stream([initMsg, success({ invalid: true })])) // attempt 1 fails
        .mockImplementationOnce(() => stream(happyPath()));                          // attempt 2 succeeds
      const report = await makeOrchestrator({ maxAttempts: 2 }).reviewPullRequest(OWNER, REPO, 2);
      expect(report).toBeDefined();
      expect(queryMock).toHaveBeenCalledTimes(2);
    }, 15_000); // includes one ~2s backoff
  });
});
