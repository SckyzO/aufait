/**
 * The half of `./devctl verify` that runs on this machine, with the token: what the instance says
 * comes on its standard input. Exit code 0: every figure agrees; 1: some differ; 2: not compared.
 */
import { readFileSync } from 'node:fs';
import { text } from 'node:stream/consumers';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { compare } from './compare.ts';
import { VerifyError } from './github.ts';
import type { Instance } from './read.ts';

async function main(): Promise<0 | 1> {
  const { values, positionals } = parseArgs({
    options: { details: { type: 'boolean' } },
    allowPositionals: true,
  });
  const token = readFileSync(process.env.VERIFY_TOKEN_FILE ?? '', 'utf8').trim();
  // An HTTP header carries nothing else, and an error about a header would quote it.
  if (!/^[!-~]+$/.test(token)) throw new VerifyError('The token file does not hold a token alone');
  const input = await text(process.stdin);
  if (input === '') throw new VerifyError('Nothing was read from the instance');
  const { output, code } = await compare(JSON.parse(input) as Instance, {
    token,
    source: positionals[0],
    forge: process.env.VERIFY_FORGE || undefined,
    details: values.details,
    colour: process.env.VERIFY_COLOUR === '1',
    fetch,
    sleep: (ms) => sleep(ms),
    note: (message) => process.stderr.write(`${message}\n`),
  });
  process.stdout.write(`${output}\n`);
  return code;
}

try {
  process.exitCode = await main();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`verify: ${message}\n`);
  process.exitCode = 2;
}
