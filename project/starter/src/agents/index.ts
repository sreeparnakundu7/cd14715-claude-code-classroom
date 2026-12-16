/**
 * Subagent exports
 *
 * Exports all three agent definitions plus a registry object that the
 * orchestrator passes to the Claude Agent SDK `query({ options: { agents } })`.
 * Note: ES modules require the .js extension in import paths.
 */
import type { AgentDefinition } from '@anthropic-ai/claude-agent-sdk';
import { codeQualityAnalyzer } from './code-quality-analyzer.js';
import { testCoverageAnalyzer } from './test-coverage-analyzer.js';
import { refactoringSuggester } from './refactoring-suggester.js';

export { codeQualityAnalyzer, testCoverageAnalyzer, refactoringSuggester };

/** Agent names - MUST match the names used in the orchestrator prompt. */
export const AGENT_NAMES = {
  CODE_QUALITY: 'code-quality-analyzer',
  TEST_COVERAGE: 'test-coverage-analyzer',
  REFACTORING: 'refactoring-suggester',
} as const;

/** Registry of all subagents, passed to query({ options: { agents } }) in orchestrator.ts */
export const agents: Record<string, AgentDefinition> = {
  [AGENT_NAMES.CODE_QUALITY]: codeQualityAnalyzer,
  [AGENT_NAMES.TEST_COVERAGE]: testCoverageAnalyzer,
  [AGENT_NAMES.REFACTORING]: refactoringSuggester,
};
