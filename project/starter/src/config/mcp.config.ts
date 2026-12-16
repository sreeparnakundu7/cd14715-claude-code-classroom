/**
 * Model Context Protocol (MCP) server configurations
 *
 * Required MCP Servers:
 * 1. GitHub - For PR/repo operations
 * 2. ESLint - For code linting and style analysis
 *
 * Documentation:
 * - MCP Protocol: https://modelcontextprotocol.io
 * - GitHub MCP: https://github.com/github/github-mcp-server
 * - ESLint MCP: https://eslint.org/docs/latest/use/mcp
 *
 * Both servers are pre-installed in Vocareum (/usr/local/bin), so no npx download is needed.
 * Configs are built lazily so .env (dotenv) is loaded before GITHUB_TOKEN is read.
 * No secrets are hardcoded - the token comes only from the environment.
 */
import type { McpServerConfig } from '@anthropic-ai/claude-agent-sdk';

/** Base environment every stdio server needs (PATH lets `#!/usr/bin/env node` find node). */
function baseEnv(): Record<string, string> {
  return {
    PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
    HOME: process.env.HOME ?? '',
  };
}

/**
 * GitHub MCP Server
 * Uses pre-installed binary at /usr/local/bin/mcp-server-github
 * Auth: the server expects GITHUB_PERSONAL_ACCESS_TOKEN -> mapped from our GITHUB_TOKEN
 */
export function getGitHubMcpConfig(): McpServerConfig {
  const token = process.env.GITHUB_TOKEN?.trim();
  return {
    type: 'stdio' as const,
    command: '/usr/local/bin/mcp-server-github',
    args: [],
    env: {
      ...baseEnv(),
      ...(token ? { GITHUB_PERSONAL_ACCESS_TOKEN: token } : {}),
    },
  };
}

/**
 * ESLint MCP Server (@eslint/mcp)
 * Uses pre-installed binary at /usr/local/bin/mcp
 * No authentication required.
 */
export function getEslintMcpConfig(): McpServerConfig {
  return {
    type: 'stdio' as const,
    command: '/usr/local/bin/mcp',
    args: [],
    env: baseEnv(),
  };
}

/** All MCP servers - keys become the tool prefix: mcp__github__*, mcp__eslint__* */
export function getMcpServers(): Record<string, McpServerConfig> {
  return {
    github: getGitHubMcpConfig(),
    eslint: getEslintMcpConfig(),
  };
}

/**
 * Kept for compatibility with the starter's original export name.
 * Getters make sure process.env is read at use time, not import time.
 */
export const mcpServersConfig = {
  get github(): McpServerConfig {
    return getGitHubMcpConfig();
  },
  get eslint(): McpServerConfig {
    return getEslintMcpConfig();
  },
};

/** Read-only GitHub tools (covers both GitHub MCP server generations). */
export const GITHUB_READ_TOOLS: string[] = [
  // github/github-mcp-server naming
  'mcp__github__pull_request_read',
  // @modelcontextprotocol/server-github naming
  'mcp__github__get_pull_request',
  'mcp__github__get_pull_request_files',
  'mcp__github__get_pull_request_comments',
  'mcp__github__get_pull_request_reviews',
  'mcp__github__get_pull_request_status',
  'mcp__github__get_file_contents',
];

/** ESLint MCP tool */
export const ESLINT_TOOLS: string[] = ['mcp__eslint__lint-files'];
