import type { AgentDefinition } from '@anthropic-ai/claude-agent-sdk';
import { CODE_QUALITY_ANALYZER_PROMPT } from '../prompts/code-quality-analyzer.prompt.js';

/**
 * Code Quality Analyzer subagent.
 * Least privilege: read-only local tools, one read-only GitHub tool, and Skill.
 */
export const codeQualityAnalyzer: AgentDefinition = {
  description:
    'Code quality expert. Use this agent to analyze the changed files of a pull request for security ' +
    'vulnerabilities, performance problems and best-practice/maintainability issues. Returns issues with ' +
    'file path, line number, severity and an actionable fix. Invokes Claude Skills ' +
    '(javascript-best-practices, typescript-patterns, security-analysis).',
  tools: ['Read', 'Grep', 'Glob', 'Skill', 'mcp__github__get_file_contents'],
  prompt: CODE_QUALITY_ANALYZER_PROMPT,
  model: 'inherit',
};
