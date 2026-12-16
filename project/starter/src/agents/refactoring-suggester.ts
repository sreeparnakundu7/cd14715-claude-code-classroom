import type { AgentDefinition } from '@anthropic-ai/claude-agent-sdk';
import { REFACTORING_SUGGESTER_PROMPT } from '../prompts/refactoring-suggester.prompt.js';

/**
 * Refactoring Suggester subagent.
 * Focuses on structure: patterns, modern syntax, extract method/class, dead code.
 */
export const refactoringSuggester: AgentDefinition = {
  description:
    'Refactoring and architecture expert. Use this agent to identify refactoring opportunities in a pull ' +
    'request: design patterns, modern language features, extract method/class candidates, dead or redundant ' +
    'code. Returns actionable suggestions with before/after code examples.',
  tools: ['Read', 'Grep', 'Glob', 'Skill', 'mcp__github__get_file_contents'],
  prompt: REFACTORING_SUGGESTER_PROMPT,
  model: 'inherit',
};
