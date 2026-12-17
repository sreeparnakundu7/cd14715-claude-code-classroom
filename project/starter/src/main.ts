import * as dotenv from 'dotenv';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { CodeReviewOrchestrator } from './orchestrator.js';
import * as ReportGeneratorModule from './utils/report-generator.js';
import { ReviewError, ErrorCodes, isReviewError, formatError } from './utils/error-handler.js';

// Load environment variables
dotenv.config();

const USAGE =
  'Usage:   npm run dev -- <owner> <repo> <pr-number>\n' +
  'Example: npm run dev -- udacity cd14715-simple-todo-app 1';

const hasEnv = (name: string): boolean => Boolean(process.env[name]?.trim());

/** Print a clear message and exit with a non-zero code. */
function exitWithError(message: string): never {
  console.error(`\n❌ ${message}\n`);
  process.exit(1);
}

/** Validate owner, repo and PR number. */
function validateArgs(owner?: string, repo?: string, prStr?: string): { owner: string; repo: string; prNumber: number } {
  if (!owner || !repo || !prStr) {
    return exitWithError(`Missing arguments.\n${USAGE}`);
  }
  // GitHub owner: 1-39 chars, letters/digits/hyphens, no leading or trailing hyphen
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/.test(owner)) {
    exitWithError(`Invalid owner "${owner}". Use letters, numbers and hyphens (max 39 characters).`);
  }
  // GitHub repo: letters, digits, '.', '_', '-' (max 100)
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(repo) || repo === '.' || repo === '..') {
    exitWithError(`Invalid repository name "${repo}". Use letters, numbers, ".", "_" or "-".`);
  }
  if (!/^\d+$/.test(prStr)) {
    exitWithError(`PR number must be a positive integer, got "${prStr}".\n${USAGE}`);
  }
  const prNumber = Number(prStr);
  if (!Number.isSafeInteger(prNumber) || prNumber < 1) {
    exitWithError(`PR number must be 1 or greater, got "${prStr}".`);
  }
  return { owner, repo, prNumber };
}

/** Validate authentication (Anthropic API OR AWS Bedrock). */
function validateAuthentication(): void {
  const hasAnthropic = hasEnv('ANTHROPIC_API_KEY');
  const hasBedrock = hasEnv('AWS_ACCESS_KEY_ID') && hasEnv('AWS_SECRET_ACCESS_KEY');

  if (hasAnthropic) {
    console.log('🔐 Using Anthropic API authentication');
    if (hasEnv('ANTHROPIC_BASE_URL')) console.log(`   Endpoint: ${process.env.ANTHROPIC_BASE_URL}`);
    return;
  }
  if (hasBedrock) {
    if (!hasEnv('AWS_REGION')) {
      exitWithError('AWS Bedrock credentials found but AWS_REGION is not set (e.g. AWS_REGION=us-east-1).');
    }
    process.env.CLAUDE_CODE_USE_BEDROCK = process.env.CLAUDE_CODE_USE_BEDROCK || '1';
    console.log('🔐 Using AWS Bedrock authentication');
    return;
  }
  exitWithError(
    'No authentication configured. Set ONE of the following:\n\n' +
      '  Option 1 - Anthropic API:\n' +
      '    ANTHROPIC_API_KEY=<your key>   (pre-configured in Vocareum)\n\n' +
      '  Option 2 - AWS Bedrock:\n' +
      '    AWS_ACCESS_KEY_ID=<key id>\n' +
      '    AWS_SECRET_ACCESS_KEY=<secret>\n' +
      '    AWS_REGION=us-east-1'
  );
}

/** Validate ANTHROPIC_MODEL (required for both auth methods). */
function validateModel(): void {
  if (!hasEnv('ANTHROPIC_MODEL')) {
    exitWithError(
      'ANTHROPIC_MODEL is not set. Add it to your .env file:\n' +
        '  Anthropic API: ANTHROPIC_MODEL=claude-sonnet-4-5-20250929\n' +
        '  AWS Bedrock:   ANTHROPIC_MODEL=us.anthropic.claude-sonnet-4-5-20250929-v1:0'
    );
  }
  console.log(`🤖 Model: ${process.env.ANTHROPIC_MODEL}`);
  if (!hasEnv('GITHUB_TOKEN')) {
    console.warn('⚠️  GITHUB_TOKEN not set - public repos still work, but GitHub rate limits are lower.');
  }
}

// ---------------------------------------------------------------------------
// Report generation
// ---------------------------------------------------------------------------

type Format = 'json' | 'markdown' | 'html';

/** Common method names a ReportGenerator may expose for each format. */
const METHOD_NAMES: Record<Format, string[]> = {
  json: ['generateJSON', 'generateJson', 'generateJsonReport', 'generateJSONReport', 'toJSON', 'toJson'],
  markdown: ['generateMarkdown', 'generateMarkdownReport', 'toMarkdown'],
  html: ['generateHTML', 'generateHtml', 'generateHtmlReport', 'generateHTMLReport', 'toHTML', 'toHtml'],
};

/** Use the provided ReportGenerator (instance or static methods) to render one format. */
async function renderWithReportGenerator(report: unknown, format: Format): Promise<string | undefined> {
  const mod = ReportGeneratorModule as unknown as Record<string, any>;
  const Generator = mod.ReportGenerator ?? mod.default;
  if (!Generator) return undefined;

  let instance: Record<string, any> | undefined;
  try {
    instance = new Generator(report);
  } catch {
    instance = undefined;
  }

  for (const name of METHOD_NAMES[format]) {
    const target =
      typeof instance?.[name] === 'function' ? instance :
      typeof Generator[name] === 'function' ? Generator : undefined;
    if (!target) continue;
    const output = await target[name](report);
    if (typeof output === 'string' && output.trim().length > 0) return output;
  }
  return undefined;
}

const escapeHtml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const label = (key: string): string =>
  key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ').replace(/^./, (c) => c.toUpperCase());

/** Fallback Markdown renderer (used only if ReportGenerator has no markdown method). */
function fallbackMarkdown(value: unknown, depth = 2): string {
  if (Array.isArray(value)) {
    if (value.length === 0) return '_None_\n';
    return value
      .map((item, i) =>
        typeof item === 'object' && item !== null
          ? `${'#'.repeat(Math.min(depth, 6))} ${i + 1}\n\n${fallbackMarkdown(item, depth + 1)}`
          : `- ${String(item)}\n`
      )
      .join('\n');
  }
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value as Record<string, unknown>)
      .map(([k, v]) => {
        if (typeof v === 'object' && v !== null) {
          return `${'#'.repeat(Math.min(depth, 6))} ${label(k)}\n\n${fallbackMarkdown(v, depth + 1)}`;
        }
        const text = String(v);
        return text.includes('\n') ? `**${label(k)}:**\n\n\`\`\`\n${text}\n\`\`\`\n` : `**${label(k)}:** ${text}\n`;
      })
      .join('\n');
  }
  return `${String(value)}\n`;
}

/** Fallback HTML renderer (used only if ReportGenerator has no html method). */
function fallbackHtml(report: unknown, title: string): string {
  const render = (v: unknown): string => {
    if (Array.isArray(v)) return v.length ? `<ol>${v.map((i) => `<li>${render(i)}</li>`).join('')}</ol>` : '<em>None</em>';
    if (typeof v === 'object' && v !== null) {
      return `<dl>${Object.entries(v as Record<string, unknown>)
        .map(([k, x]) => `<dt>${escapeHtml(label(k))}</dt><dd>${render(x)}</dd>`)
        .join('')}</dl>`;
    }
    const s = escapeHtml(String(v));
    return s.includes('\n') ? `<pre>${s}</pre>` : s;
  };
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>body{font-family:system-ui,sans-serif;max-width:1000px;margin:2rem auto;padding:0 1rem;line-height:1.5}
dt{font-weight:600;margin-top:.5rem}dd{margin-left:1rem}pre{background:#f4f4f4;padding:.75rem;overflow:auto}</style>
</head><body><h1>${escapeHtml(title)}</h1>${render(report)}</body></html>`;
}

/** Generate JSON, Markdown and HTML reports in reports/. Returns written file paths. */
async function saveReports(report: unknown, owner: string, repo: string, prNumber: number): Promise<string[]> {
  const root = process.env.PROJECT_ROOT?.trim() || process.cwd();
  const reportsDir = path.join(root, 'reports');
  fs.mkdirSync(reportsDir, { recursive: true });

  const baseName = path.join(reportsDir, `${owner}_${repo}_${prNumber}`);
  const title = `Code Review: ${owner}/${repo} PR #${prNumber}`;

  const json = (await renderWithReportGenerator(report, 'json')) ?? JSON.stringify(report, null, 2);
  JSON.parse(json); // guarantee the JSON file is valid
  const markdown = (await renderWithReportGenerator(report, 'markdown')) ?? `# ${title}\n\n${fallbackMarkdown(report)}`;
  const html = (await renderWithReportGenerator(report, 'html')) ?? fallbackHtml(report, title);

  const files: Array<[string, string]> = [
    [`${baseName}.json`, json],
    [`${baseName}.md`, markdown],
    [`${baseName}.html`, html],
  ];
  for (const [file, content] of files) {
    fs.writeFileSync(file, content, 'utf8');
  }
  return files.map(([file]) => file);
}

/** Helpful hint for common failures. */
function hintFor(error: unknown): string {
  if (!isReviewError(error)) return 'Check your network connection and environment configuration.';
  switch (error.code) {
    case ErrorCodes.INVALID_CONFIG:
    case ErrorCodes.MISSING_API_KEY:
      return 'Check your .env file (ANTHROPIC_MODEL, PROJECT_ROOT) and workspace credentials.';
    case ErrorCodes.MISSING_GITHUB_TOKEN:
    case ErrorCodes.GITHUB_API_ERROR:
    case ErrorCodes.PR_NOT_FOUND:
      return 'Check that the repo and PR exist and that GITHUB_TOKEN is valid.';
    case ErrorCodes.RATE_LIMITED:
      return 'Rate limit hit - wait a minute and try again, or set GITHUB_TOKEN.';
    case ErrorCodes.AGENT_TIMEOUT:
      return 'The review took too long - try again or raise REVIEW_TIMEOUT_MS in .env.';
    case ErrorCodes.STRUCTURED_OUTPUT_FAILED:
      return 'The agent output did not match the ReviewReport schema - run again.';
    case ErrorCodes.RETRY_EXHAUSTED:
      return 'All retries failed - see the last error above.';
    default:
      return 'Run with LOG_LEVEL=debug in .env for more detail.';
  }
}

/**
 * Main entry point for the Claude Multi-Agent Code Review System
 * Usage: npm run dev -- <owner> <repo> <pr-number>
 */
async function main(): Promise<void> {
  const [ownerArg, repoArg, prStr] = process.argv.slice(2);

  // Validate command line arguments
  const { owner, repo, prNumber } = validateArgs(ownerArg, repoArg, prStr);

  // Validate authentication and model
  validateAuthentication();
  validateModel();

  console.log(`\n🔍 Reviewing ${owner}/${repo} PR #${prNumber}...\n`);
  const started = Date.now();

  try {
    // Create orchestrator and run the review
    const orchestrator = new CodeReviewOrchestrator();
    const report = await orchestrator.reviewPullRequest(owner, repo, prNumber);

    if (!report) {
      throw new ReviewError('Orchestrator returned an empty report', ErrorCodes.STRUCTURED_OUTPUT_FAILED);
    }

    // Generate formatted reports
    const files = await saveReports(report, owner, repo, prNumber);

    console.log(`\n✅ Review complete in ${Math.round((Date.now() - started) / 1000)}s. Reports saved:`);
    files.forEach((f) => console.log(`   📄 ${f}`));
  } catch (error) {
    console.error(`\n❌ Review failed: ${formatError(error)}`);
    console.error(`💡 ${hintFor(error)}\n`);
    process.exitCode = 1;
  }
}

main();
