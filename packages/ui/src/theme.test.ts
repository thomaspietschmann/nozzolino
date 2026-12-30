import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';

const COMPONENTS = join(import.meta.dirname, 'components');

describe('light theme', () => {
  it('never puts white text on a pale accent colour', () => {
    const unreadable = readdirSync(COMPONENTS)
      .filter((file) => file.endsWith('.tsx'))
      .flatMap((file) =>
        readFileSync(join(COMPONENTS, file), 'utf8')
          .split('\n')
          .filter(
            (line) =>
              /(?<![\w:-])bg-accent\/[1-5]0/.test(line) && /(?<![\w:-])text-white/.test(line)
          )
          .map((line) => `${file}: ${line.trim()}`)
      );
    expect(unreadable).toEqual([]);
  });
});
