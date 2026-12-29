import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { DataDirError } from '../../src/server/db/database.ts';
import { createLogger } from '../../src/server/log.ts';
import { createVault, VaultError } from '../../src/server/secrets.ts';

const SECRET = 'a made-up secret of forty characters, ok';
const TOKEN = 'made-up-token-0123456789';
const CONTEXT = 'source:3:token';

let dir: string;
let keyFile: string;
let written: string[];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aufait-'));
  keyFile = join(dir, 'aufait.key');
  written = [];
});

afterEach(() => {
  chmodSync(dir, 0o755);
  rmSync(dir, { recursive: true });
});

const vault = (secret: string | null = SECRET) =>
  createVault(
    secret,
    dir,
    createLogger('debug', (line) => written.push(line))
  );

const events = () => written.map((line) => JSON.parse(line));
/** All that it says: one more field could be the key. */
const warning = (event: string) => ({
  time: expect.any(String),
  level: 'warn',
  event,
  path: keyFile,
  advice: expect.stringContaining('APP_SECRET'),
});

function failure(run: () => unknown): Error {
  try {
    run();
  } catch (error) {
    if (error instanceof Error) return error;
  }
  throw new Error('expected an error');
}

describe('sealing', () => {
  test('opens what it sealed, after a restart too', () => {
    const sealed = vault().seal(TOKEN, CONTEXT);
    expect(vault().open(sealed, CONTEXT)).toBe(TOKEN);
  });

  // Made with WebCrypto. If it no longer opens, neither does any token already stored.
  test('opens a token sealed outside this code, from the same secret', () => {
    const sealed = 'AAECAwQFBgcICQoL9K4l8QeSMyV//1qz/6Xnjn0NpXMPVT9OGoVbvzkEw6vgjgF+fx438g==';
    expect(vault().open(Buffer.from(sealed, 'base64'), CONTEXT)).toBe(TOKEN);
  });

  test('keeps any text as it is', () => {
    const { seal, open } = vault();
    for (const text of ['', 'é🔑\n']) expect(open(seal(text, CONTEXT), CONTEXT)).toBe(text);
  });

  test('never seals the same text the same way', () => {
    const { seal } = vault();
    const [first, second] = [seal(TOKEN, CONTEXT), seal(TOKEN, CONTEXT)];
    expect(first.subarray(0, 12)).not.toEqual(second.subarray(0, 12));
    expect(first.subarray(12)).not.toEqual(second.subarray(12));
  });

  test('the text does not show', () =>
    expect(Buffer.from(vault().seal(TOKEN, CONTEXT)).includes(TOKEN)).toBe(false));

  // The nonce, the text and the tag: none of them can change.
  test('refuses a change of any byte', () => {
    const { seal, open } = vault();
    const sealed = seal(TOKEN, CONTEXT);
    for (const index of sealed.keys()) {
      const changed = Uint8Array.from(sealed);
      changed[index]! ^= 1;
      expect(() => open(changed, CONTEXT)).toThrow(VaultError);
    }
  });

  test('refuses what is cut short, or longer', () => {
    const { seal, open } = vault();
    const sealed = seal(TOKEN, CONTEXT);
    for (let length = 0; length < sealed.length; length++) {
      expect(() => open(sealed.subarray(0, length), CONTEXT)).toThrow(VaultError);
    }
    expect(() => open(Buffer.concat([sealed, Buffer.of(0)]), CONTEXT)).toThrow(VaultError);
  });

  test('refuses the token of another source', () => {
    const { seal, open } = vault();
    expect(() => open(seal(TOKEN, CONTEXT), 'source:4:token')).toThrow(VaultError);
  });

  test('refuses another secret, and says nothing of what it holds', () => {
    const sealed = vault().seal(TOKEN, CONTEXT);
    const other = 'another made-up secret, just as long as it';
    const error = failure(() => vault(other).open(sealed, CONTEXT));
    expect(error).toBeInstanceOf(VaultError);
    // Word for word: the derived key must not show either, and no test knows it.
    expect(error.message).toBe('source:3:token was sealed with another key, or changed since');
    const told = `${error.message} ${error.stack} ${String(error.cause)}`;
    for (const hidden of [TOKEN, SECRET, other]) expect(told).not.toContain(hidden);
  });
});

describe('without a secret', () => {
  test('creates a key only its owner can read, and advises a secret', () => {
    vault(null);
    expect(statSync(keyFile).mode & 0o777).toBe(0o600);
    expect(readFileSync(keyFile)).toHaveLength(32);
    expect(events()).toEqual([warning('key_in_data_dir')]);
  });

  test('reads the same key at the next start', () => {
    const sealed = vault(null).seal(TOKEN, CONTEXT);
    const key = readFileSync(keyFile);
    expect(vault(null).open(sealed, CONTEXT)).toBe(TOKEN);
    expect(readFileSync(keyFile)).toEqual(key);
  });

  test('each instance has a key of its own', () => {
    const sealed = vault(null).seal(TOKEN, CONTEXT);
    rmSync(keyFile);
    expect(() => vault(null).open(sealed, CONTEXT)).toThrow(VaultError);
  });

  test.each([0, 31, 33])('refuses a key file of %i bytes, and leaves it as it is', (size) => {
    writeFileSync(keyFile, Buffer.alloc(size, 7));
    const error = failure(() => vault(null));
    expect(error).toBeInstanceOf(DataDirError);
    // Nothing of what it holds: a key with a line break after it is still the key.
    expect(error.message.split('. ')[0]).toBe(`${keyFile} holds ${size} bytes instead of 32`);
    expect(error.message).toMatch(/restore it.*or delete it/i);
    expect(readFileSync(keyFile)).toEqual(Buffer.alloc(size, 7));
  });

  test('a data directory it cannot write to is refused with the way out', () => {
    chmodSync(dir, 0o555);
    const error = failure(() => vault(null));
    expect(error).toBeInstanceOf(DataDirError);
    expect(error.message).toContain('chown');
  });

  test('a key file it cannot read too', () => {
    writeFileSync(keyFile, Buffer.alloc(32), { mode: 0o000 });
    const error = failure(() => vault(null));
    expect(error).toBeInstanceOf(DataDirError);
    expect(error.message).toContain('chown');
  });
});

describe('with a secret', () => {
  test('writes no file and has nothing to say', () => {
    vault();
    expect(existsSync(keyFile)).toBe(false);
    expect(written).toEqual([]);
  });

  test('leaves an older key file alone, and says that it no longer serves', () => {
    const sealed = vault(null).seal(TOKEN, CONTEXT);
    const key = readFileSync(keyFile);
    written = [];
    expect(() => vault().open(sealed, CONTEXT)).toThrow(VaultError);
    expect(readFileSync(keyFile)).toEqual(key);
    expect(events()).toEqual([warning('key_file_ignored')]);
  });
});
