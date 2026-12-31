import { expect, test } from 'vitest';
import { breakable } from '../../src/web/pages/settings/data.tsx';

test('a long word of a file name gets places to break, and no character is cut in two', () => {
  // The symbol takes two UTF-16 units, the 12th and 13th of the name.
  const name = `${'a'.repeat(11)}😀${'b'.repeat(12)}.json`;
  expect(breakable(name)).toBe(`${'a'.repeat(11)}😀\u200b${'b'.repeat(12)}\u200b.json`);
});
