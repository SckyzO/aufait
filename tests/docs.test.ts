import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { readEnv } from '../src/server/env.ts';

test('the defaults in the README are those of a fresh instance', () => {
  const lines = readFileSync('README.md', 'utf8').split('\n');
  const env = readEnv({});
  for (const [key, value] of Object.entries({
    PORT: env.port,
    DATA_DIR: env.dataDir,
    LOG_LEVEL: env.logLevel,
    DEMO: env.demo,
  })) {
    const row = lines.find((line) => line.startsWith(`| \`${key}\``));
    expect(row?.split('|')[2]?.trim(), key).toBe(`\`${value}\``);
  }
});
