import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ReviewReportSchema } from '../src/types/report-types';

const reportsDir = path.join(process.env.PROJECT_ROOT || process.cwd(), 'reports');
const REPO = 'udacity_cd14715-simple-todo-app';

/** Collect JSON paths whose value is missing/placeholder (not words inside sentences) */
function findEmptyValues(value: unknown, path = 'report'): string[] {
  if (value === undefined || value === null) return [path];
  if (typeof value === 'string') {
    const v = value.trim().toLowerCase();
    return v === '' || v === 'undefined' || v === 'null' || v === 'nan' ? [path] : [];
  }
  if (typeof value === 'number') return Number.isFinite(value) ? [] : [path];
  if (Array.isArray(value)) return value.flatMap((item, i) => findEmptyValues(item, `${path}[${i}]`));
  if (typeof value === 'object') {
    return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) => findEmptyValues(v, `${path}.${k}`));
  }
  return [];
}

describe('Integration: generated PR analysis reports', () => {
  for (const pr of [1, 2, 3]) {
    const base = path.join(reportsDir, `${REPO}_${pr}`);
    const exists = fs.existsSync(`${base}.json`);

    // Skipped until you run: npm run dev -- udacity cd14715-simple-todo-app <pr>
    it.skipIf(!exists)(`PR #${pr}: JSON, Markdown and HTML reports are complete and valid`, () => {
      const data = JSON.parse(fs.readFileSync(`${base}.json`, 'utf8'));
      const report = data.report ?? data;

      // 1. Matches the ReviewReport schema
      const parsed = ReviewReportSchema.safeParse(report);
      if (!parsed.success) console.error(parsed.error.issues);
      expect(parsed.success).toBe(true);

      // 2. No empty / "undefined" / "null" / NaN values anywhere in the JSON
      expect(findEmptyValues(report)).toEqual([]);

      // 3. Markdown and HTML exist and contain no rendered placeholder values
      const md = fs.readFileSync(`${base}.md`, 'utf8');
      const html = fs.readFileSync(`${base}.html`, 'utf8');
      expect(md.length).toBeGreaterThan(200);
      expect(html).toMatch(/<html/i);
      expect(md).not.toMatch(/:\**\s*(undefined|null|NaN)\s*$/m);      // e.g. "**Score:** undefined"
      expect(md).not.toMatch(/\|\s*(undefined|null|NaN)\s*\|/);        // empty table cell
      expect(html).not.toMatch(/>\s*(undefined|null|NaN)\s*</);         // empty HTML element
    });
  }
});

describe('Integration: real API run', () => {
  // Uses real API keys and costs money - run manually with RUN_INTEGRATION=1
  it.skipIf(process.env.RUN_INTEGRATION !== '1')('should review a real small PR', async () => {
    (await import('dotenv')).config();
    const { CodeReviewOrchestrator } = await import('../src/orchestrator');
    const report = await new CodeReviewOrchestrator().reviewPullRequest('udacity', 'cd14715-simple-todo-app', 1);
    expect(ReviewReportSchema.safeParse(report).success).toBe(true);
  }, 30 * 60_000);
});
