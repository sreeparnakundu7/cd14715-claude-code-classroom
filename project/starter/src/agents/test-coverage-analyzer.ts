import type { AgentDefinition } from '@anthropic-ai/claude-agent-sdk';
import { TEST_COVERAGE_ANALYZER_PROMPT } from '../prompts/test-coverage-analyzer.prompt.js';

/**
 * Test Coverage Analyzer subagent.
 * Compares changed source files with test files to estimate coverage and suggest tests.
 */
export const testCoverageAnalyzer: AgentDefinition = {
  description:
    'Test coverage expert. Use this agent to find functions/methods in a pull request that have no tests, ' +
    'estimate the coverage percentage, prioritise critical untested paths and suggest specific test cases ' +
    'with meaningful assertions.',
  tools: ['Read', 'Grep', 'Glob', 'Skill', 'mcp__github__get_file_contents'],
  prompt: TEST_COVERAGE_ANALYZER_PROMPT,
  model: 'inherit',
};
