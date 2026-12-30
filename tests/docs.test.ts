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

test('the image that people are told to run is this version', () => {
  const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
  for (const file of ['README.md', 'compose.yaml']) {
    const named = readFileSync(file, 'utf8').matchAll(/sckyzo\/aufait[:/]v?(\d[\w.-]*\w|latest)/gi);
    expect(new Set([...named].map((match) => match[1])), file).toEqual(new Set([version]));
  }
});
