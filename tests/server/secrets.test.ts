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
    const told = `${error.message} ${error.stack} ${String(error.cause)}`;
    for (const hidden of [TOKEN, SECRET, other]) expect(told).not.toContain(hidden);
  });
});

describe('without a secret', () => {
  test('creates a key only its owner can read, and advises a secret', () => {
    vault(null);
    expect(statSync(keyFile).mode & 0o777).toBe(0o600);
    expect(readFileSync(keyFile)).toHaveLength(32);
    expect(events()).toMatchObject([{ level: 'warn', event: 'key_in_data_dir', path: keyFile }]);
    expect(written.join()).toContain('APP_SECRET');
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
    expect(error.message).toContain(keyFile);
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
    expect(events()).toMatchObject([{ level: 'warn', event: 'key_file_ignored', path: keyFile }]);
  });
});
