/** Encrypts the tokens that the database keeps. */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { accessError, DataDirError } from './db/database.ts';
import type { Logger } from './log.ts';

const ALGORITHM = 'aes-256-gcm';
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

/**
 * `context` says what a text is for (see `tokenContext`: `source:3:https://forge.example:token`).
 * It is not hidden, but a text only opens in the context it was sealed in: one copied to another
 * row of the database is refused.
 */
export type Vault = {
  /** The nonce, the encrypted text, then the tag. */
  seal(text: string, context: string): Uint8Array;
  /** Throws a VaultError if the key or the context is another one, or if any byte changed. */
  open(sealed: Uint8Array, context: string): string;
};

export class VaultError extends Error {
  override name = 'VaultError';
}

/** `secret` is long and random (see `readEnv`). Without one, the key is a file beside the data. */
export function createVault(secret: string | null, dataDir: string, log: Logger): Vault {
  const path = join(dataDir, 'aufait.key');
  if (secret !== null && existsSync(path)) {
    log.warn('key_file_ignored', {
      path,
      advice: 'APP_SECRET is used instead: paste again the tokens saved before it was set',
    });
  }
  const key = deriveKey(secret ?? readKeyFile(path));
  if (secret === null) {
    log.warn('key_in_data_dir', {
      path,
      advice: 'Whoever copies the data can read the tokens: set APP_SECRET or APP_SECRET_FILE',
    });
  }

  return {
    seal(text, context) {
      const nonce = randomBytes(NONCE_BYTES);
      const cipher = createCipheriv(ALGORITHM, key, nonce, { authTagLength: TAG_BYTES });
      cipher.setAAD(Buffer.from(context));
      const encrypted = [cipher.update(text, 'utf8'), cipher.final()];
      return Buffer.concat([nonce, ...encrypted, cipher.getAuthTag()]);
    },
    open(sealed, context) {
      try {
        const nonce = sealed.subarray(0, NONCE_BYTES);
        const encrypted = sealed.subarray(NONCE_BYTES, -TAG_BYTES);
        const decipher = createDecipheriv(ALGORITHM, key, nonce, { authTagLength: TAG_BYTES });
        decipher.setAAD(Buffer.from(context));
        decipher.setAuthTag(sealed.subarray(-TAG_BYTES));
        // `final` checks the tag: nothing decrypted may leave before it.
        return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
      } catch {
        throw new VaultError(`${context} was sealed with another key, or changed since`);
      }
    },
  };
}

// The secret is already random: this only gives it the size of a key, for this use alone.
function deriveKey(secret: string | Uint8Array): Uint8Array {
  return new Uint8Array(hkdfSync('sha256', secret, '', 'aufait vault', KEY_BYTES));
}

function readKeyFile(path: string): Uint8Array {
  let key: Uint8Array;
  try {
    createKeyFile(path);
    // Even when just created: what serves is what the next start will find.
    key = readFileSync(path);
  } catch (error) {
    throw isAccessError(error) ? accessError(path, error) : error;
  }
  if (key.length !== KEY_BYTES) {
    throw new DataDirError(
      `${path} holds ${key.length} bytes instead of ${KEY_BYTES}. Restore it from a backup, or delete it: a new one is then created, and the tokens of the sources have to be pasted again`
    );
  }
  return key;
}

/** Does nothing if there is one: replacing it would lose every token. */
function createKeyFile(path: string): void {
  try {
    // `flush`: the key must not reach the disk after the first token it seals.
    writeFileSync(path, randomBytes(KEY_BYTES), { flag: 'wx', mode: 0o600, flush: true });
  } catch (error) {
    if (codeOf(error) !== 'EEXIST') throw error;
  }
}

function isAccessError(error: unknown): error is Error {
  return ['EACCES', 'EPERM', 'EROFS', 'ENOENT'].includes(codeOf(error));
}

function codeOf(error: unknown): string {
  return error instanceof Error && 'code' in error ? String(error.code) : '';
}
