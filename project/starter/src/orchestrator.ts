import * as fs from 'node:fs';
import * as path from 'node:path';
import { query, type Options } from '@anthropic-ai/claude-agent-sdk';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { ReviewReportSchema, type ReviewReport } from './types/report-types.js';
import { agents, AGENT_NAMES } from './agents/index.js';
import { buildOrchestratorPrompt } from './prompts/index.js';
import { getMcpServers, GITHUB_READ_TOOLS, ESLINT_TOOLS } from './config/mcp.config.js';
import { withRetry, withTimeout, ReviewError, ErrorCodes, isRetryableError } from './utils/error-handler.js';
import { RateLimiter, withRateLimit, type RateLimiterConfig } from './utils/rate-limiter.js';

/**
 * Orchestrator configuration options
 */
export interface OrchestratorOptions {
  /** Model id - defaults to process.env.ANTHROPIC_MODEL (never hardcoded) */
  model?: string;
  /** Folder containing .claude/skills - defaults to PROJECT_ROOT, then cwd */
  projectRoot?: string;
  /** Max turns for the whole multi-agent conversation */
  maxTurns?: number;
  /** Timeout for one complete review attempt (ms) */
  timeoutMs?: number;
  /** Total attempts for the review (exponential backoff between attempts) */
  maxAttempts?: number;
  /** Print every tool call */
  verbose?: boolean;
  /** Custom rate limits (ignored if rateLimiter is passed) */
  rateLimits?: Partial<RateLimiterConfig>;
  /** Optional shared rate limiter */
  rateLimiter?: RateLimiter;
}

/** Estimated tokens for one complete review run (used by the rate limiter) */
const ESTIMATED_TOKENS_PER_REVIEW = 50_000;

/** Read a non-empty environment variable. */
function readEnv(name: string): string | undefined {
  const value = process.env[name];
  return value && value.trim() !== '' ? value.trim() : undefined;
}

/** Convert the ReviewReport Zod schema to JSON Schema for SDK structured outputs. */
export function getReviewReportJsonSchema(): Record<string, unknown> {
  const convert = zodToJsonSchema as unknown as (schema: unknown, opts?: unknown) => Record<string, unknown>;
  const schema = { ...convert(ReviewReportSchema, { $refStrategy: 'root' }) };
  delete schema.$schema; // meta-schema key is not needed by the SDK
  return schema;
}

/** Fallback: pull a JSON object out of plain text if structured_output is missing. */
function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate: string = fenced?.[1] ?? text;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start === -1 || end <= start) return undefined;
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    return undefined;
  }
}

/**
 * Main Code Review Orchestrator
 * Coordinates subagents to analyze pull requests and generate comprehensive reports
 */
export class CodeReviewOrchestrator {
  private readonly model: string;
  private readonly projectRoot: string;
  private readonly maxTurns: number;
  private readonly timeoutMs: number;
  private readonly maxAttempts: number;
  private readonly verbose: boolean;
  private readonly limiter: RateLimiter;

  constructor(options: OrchestratorOptions = {}) {
    this.model = options.model ?? readEnv('ANTHROPIC_MODEL') ?? '';
    if (!this.model) {
      throw new ReviewError('ANTHROPIC_MODEL is not set - add it to your .env file', ErrorCodes.INVALID_CONFIG);
    }
    this.projectRoot = options.projectRoot ?? readEnv('PROJECT_ROOT') ?? process.cwd();
    this.maxTurns = options.maxTurns ?? Number(readEnv('MAX_TURNS') ?? 60);
    this.timeoutMs = options.timeoutMs ?? Number(readEnv('REVIEW_TIMEOUT_MS') ?? 1_200_000); // 20 min
    this.maxAttempts = options.maxAttempts ?? 2;
    this.verbose = options.verbose ?? readEnv('LOG_LEVEL') === 'debug';
    this.limiter = options.rateLimiter ?? new RateLimiter({ maxConcurrent: 1, ...options.rateLimits });
  }

  /** Effective configuration (useful for tests and logging) */
  getConfig() {
    return {
      model: this.model,
      projectRoot: this.projectRoot,
      maxTurns: this.maxTurns,
      timeoutMs: this.timeoutMs,
      maxAttempts: this.maxAttempts,
      rateLimitStatus: this.limiter.getStatus(),
    };
  }

  /**
   * Review a pull request using parallel subagent analysis
   * @param owner - Repository owner
   * @param repo - Repository name
   * @param prNumber - Pull request number
   * @returns Complete review report
   */
  async reviewPullRequest(owner: string, repo: string, prNumber: number): Promise<ReviewReport> {
    if (!owner || !repo || !Number.isInteger(prNumber) || prNumber <= 0) {
      throw new ReviewError('owner, repo and a positive integer PR number are required', ErrorCodes.VALIDATION_FAILED);
    }

    return withRetry(
      () => withRateLimit(this.limiter, () => this.runWithTimeout(owner, repo, prNumber), ESTIMATED_TOKENS_PER_REVIEW),
      this.maxAttempts, // total attempts
      2000,             // base delay: 2s, then 4s ...
      isRetryableError
    );
  }

  /** Run one attempt; on timeout, stop the SDK run so it doesn't keep spending tokens. */
  private async runWithTimeout(owner: string, repo: string, prNumber: number): Promise<ReviewReport> {
    const controller = new AbortController();
    try {
      return await withTimeout(
        () => this.runReview(owner, repo, prNumber, controller),
        this.timeoutMs,
        `Review of ${owner}/${repo}#${prNumber} timed out after ${this.timeoutMs}ms`
      );
    } catch (error) {
      controller.abort();
      throw error;
    }
  }

  /** SDK options: model from env, MCP servers, subagents, Task tool, structured output. */
  private buildOptions(controller: AbortController): Options {
    const permissionMode = readEnv('CLAUDE_PERMISSION_MODE') ?? 'bypassPermissions'; // non-interactive / CI
    const options: Record<string, unknown> = {
      model: this.model,
      cwd: this.projectRoot,
      settingSources: ['project'], // loads .claude/skills so the Skill tool works
      mcpServers: getMcpServers(),
      agents, // code-quality-analyzer, test-coverage-analyzer, refactoring-suggester
      // Task spawns subagents ('Agent' is its alias in newer Claude Code versions)
      allowedTools: ['Task', 'Agent', 'Skill', 'Read', 'Grep', 'Glob', ...GITHUB_READ_TOOLS, ...ESLINT_TOOLS],
      disallowedTools: ['Write', 'Edit', 'MultiEdit', 'NotebookEdit', 'Bash'],
      permissionMode,
      maxTurns: this.maxTurns,
      abortController: controller,
      outputFormat: { type: 'json_schema', schema: getReviewReportJsonSchema() },
    };
    if (permissionMode === 'bypassPermissions') {
      options.allowDangerouslySkipPermissions = true; // required by newer SDK versions
    }
    if (this.verbose) {
      options.stderr = (data: string) => process.stderr.write(`[claude] ${data}`);
    }
    return options as Options;
  }

  /** One review attempt: stream SDK messages, capture structured_output, validate with Zod. */
  private async runReview(
    owner: string,
    repo: string,
    prNumber: number,
    controller: AbortController,
  ): Promise<ReviewReport> {
    const schemaText = JSON.stringify(getReviewReportJsonSchema(), null, 2);
    const prompt = buildOrchestratorPrompt(owner, repo, prNumber, schemaText);
    const spawned = new Set<string>();
    let candidate: unknown;
    let resultText = '';

    console.log(`Reviewing ${owner}/${repo}#${prNumber} with model ${this.model}`);
    const stream = query({ prompt, options: this.buildOptions(controller) });

    for await (const message of stream) {
      const msg = message as unknown as Record<string, any>;

      // MCP connection status
      if (msg.type === 'system' && msg.subtype === 'init') {
        const servers = (msg.mcp_servers ?? []) as Array<{ name: string; status: string }>;
        servers.forEach((s) => console.log(`  MCP server "${s.name}": ${s.status}`));
      }

      // Subagent spawns, MCP and Skill calls
      if (msg.type === 'assistant' && Array.isArray(msg.message?.content)) {
        for (const block of msg.message.content) {
          if (block?.type !== 'tool_use') continue;
          const isSpawn = block.name === 'Task' || block.name === 'Agent';
          if (isSpawn && block.input?.subagent_type) {
            spawned.add(String(block.input.subagent_type));
            console.log(`  -> spawned subagent: ${block.input.subagent_type}`);
          } else if (this.verbose || String(block.name).startsWith('mcp__') || block.name === 'Skill') {
            const skill = block.name === 'Skill' && block.input?.skill ? ` (${block.input.skill})` : '';
            console.log(`  tool: ${block.name}${skill}`);
          }
        }
      }

      // Final result
      if (msg.type === 'result') {
        if (msg.subtype === 'success') {
          candidate = msg.structured_output;
          resultText = typeof msg.result === 'string' ? msg.result : '';
          console.log(`  finished in ${msg.num_turns} turns, cost $${Number(msg.total_cost_usd ?? 0).toFixed(4)}`);
        } else {
          throw new ReviewError(`Orchestrator run ended with "${msg.subtype}"`, ErrorCodes.AGENT_FAILED, { errors: msg.errors });
        }
      }
    }

    // Graceful degradation: warn (don't fail) if a subagent was never spawned
    const missing = (Object.values(AGENT_NAMES) as string[]).filter((name) => !spawned.has(name));
    if (missing.length > 0) {
      console.warn(`  Warning: subagent(s) not spawned: ${missing.join(', ')}`);
    }

    if (candidate === undefined || candidate === null) {
      candidate = extractJson(resultText);
    }
    if (candidate === undefined) {
      throw new ReviewError('No structured output returned by the orchestrator', ErrorCodes.STRUCTURED_OUTPUT_FAILED);
    }

    const parsed = ReviewReportSchema.safeParse(candidate);
    if (!parsed.success) {
      const issues = parsed.error.issues
        .slice(0, 10)
        .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
        .join('; ');
      throw new ReviewError(
        `Report failed ReviewReport schema validation: ${issues}`,
        ErrorCodes.STRUCTURED_OUTPUT_FAILED,
        { issues: parsed.error.issues }
      );
    }
    return parsed.data as ReviewReport;
  }
}

/** Alias so the guide's quick test `import { Orchestrator } from './orchestrator.js'` also works. */
export { CodeReviewOrchestrator as Orchestrator };
