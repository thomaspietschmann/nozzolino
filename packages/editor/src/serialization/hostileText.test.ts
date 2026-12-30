import { describe, expect, it } from 'vitest';
import { fromMarkdown } from '../index.js';

describe('opening a note of many brackets', () => {
  // Took minutes with regular expressions that ran to the end of the text at every bracket.
  it.each(['[', '[[', '[[a||', '[^', 'x\n[['])('takes linear time for a long run of %j', (part) => {
    const text = 'x' + part.repeat(100_000);
    const start = performance.now();
    fromMarkdown(text);
    expect(performance.now() - start).toBeLessThan(3_000);
  });
});
