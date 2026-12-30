/**
 * What an instance says is open, read from its database. `./devctl verify` runs this file inside
 * the container of the instance, from its standard input and in /app/src: the imports below are
 * then found there, and the image does not have to hold this file.
 */
import { join } from 'node:path';
import { Database } from 'node:sqlite';
import { createSnapshot } from '../src/server/collect/snapshot.ts';
import { createStores } from '../src/server/db/stores.ts';
import type { Repo } from '../src/shared/model.ts';
import type { OwnerKind, OwnerMode } from '../src/shared/sources.ts';

export type Instance = {
  sources: {
    id: string;
    name: string;
    kind: string;
    baseUrl: string;
    publicUrl: string;
    lastSuccessAt: number | null;
    owners: { login: string; kind: OwnerKind; mode: OwnerMode }[];
  }[];
  repos: {
    id: string; // `${host}/${forge's own id}`
    sourceId: string;
    owner: string;
    name: string;
    follow: Repo['follow'] | null; // null: not shown
  }[];
  /** The open ones only. */
  items: {
    ref: string; // what the forge calls it
    repoId: string;
    number: number;
    type: 'issue' | 'pr';
    updatedAt: number;
    involved: boolean;
    review: 'me' | 'team' | null;
  }[];
};

export function readInstance(path: string): Instance {
  // Read only: the server is writing to this file, and a check must not create or migrate it.
  const db = new Database(path, { readOnly: true, timeout: 5000 });
  try {
    const stores = createStores(db);
    // One picture of the file, even if a collection ends meanwhile.
    db.exec('BEGIN');
    const snapshot = createSnapshot(stores, Date.now)();
    const shown = new Map(snapshot.repos.map((repo) => [repo.id, repo.follow]));
    const items = new Map(snapshot.items.map((item) => [item.id, item]));
    // Field by field: a source also holds its token, which must not leave this process.
    return {
      sources: stores.sources.all().map((source) => ({
        id: source.id,
        name: source.name,
        kind: source.kind,
        baseUrl: source.baseUrl,
        publicUrl: source.publicUrl,
        lastSuccessAt: source.lastSuccessAt,
        owners: source.owners.map(({ login, kind, mode }) => ({ login, kind, mode })),
      })),
      repos: stores.forge.repos().map(({ id, sourceId, owner, name }) => ({
        id,
        sourceId,
        owner: owner.login,
        name,
        follow: shown.get(id) ?? null,
      })),
      items: stores.forge
        .items()
        .filter((item) => item.state === 'open')
        .map(({ id, ref, repoId, number, type, updatedAt }) => ({
          ref,
          repoId,
          number,
          type,
          updatedAt,
          involved: items.get(id)?.involvesMe ?? false,
          review: items.get(id)?.reviewRequest?.by ?? null,
        })),
    };
  } finally {
    db.close();
  }
}

if (process.env.VERIFY_READ === '1') {
  const path = join(process.env.DATA_DIR || '/data', 'aufait.db');
  process.stdout.write(JSON.stringify(readInstance(path)));
}
