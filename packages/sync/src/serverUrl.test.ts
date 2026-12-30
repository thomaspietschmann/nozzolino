import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { androidUrlProblem } from './serverUrl.js';

/** SyncRulesTest.kt reads the same file, so that both passes accept the same addresses. */
const cases = JSON.parse(
  readFileSync(new URL('./serverUrlCases.json', import.meta.url), 'utf8'),
) as { allowed: string[]; refused: string[] };

describe('androidUrlProblem', () => {
  it.each(cases.allowed)('accepts %j', (url) => {
    expect(androidUrlProblem(url)).toBeNull();
  });

  it.each(cases.refused)('refuses %j', (url) => {
    expect(androidUrlProblem(url)).toContain('https://');
  });
});
