import { createDemo } from '../demo/dataset.ts';
import type { Repo, Snapshot } from '../shared/model.ts';
import type { Stores } from './db/stores.ts';
import type { Env } from './env.ts';
import type { ForgeRepo } from './forges/connector.ts';

type Demo = ReturnType<typeof createDemo>;

/** Fills `stores`, which must be in memory, and gives what stands for the collection. */
export function startDemo(
  variant: Exclude<Env['demo'], 'off'>,
  stores: Stores,
  now: () => number
): () => Snapshot {
  const startedAt = now();
  const demo = createDemo(startedAt, variant);
  const { snapshot } = demo;
  stores.marks.restore(demo.marks);
  stores.visit.set(demo.visit);
  stores.atomic(() => fillSettings(stores, demo, startedAt));

  return () => {
    // Hiding a repository is there to be tried, and the made-up data knows nothing of my choices.
    const hidden = new Set(
      stores.forge
        .repos()
        .filter(({ choice }) => choice.follow === 'hidden')
        .map(({ id }) => id)
    );
    return {
      ...snapshot,
      repos: snapshot.repos.filter(({ id }) => !hidden.has(id)),
      items: snapshot.items.filter(({ repoId }) => !hidden.has(repoId)),
      // Only the sources follow the clock, as if they were still being read: otherwise they would
      // all be late after two hours. An item whose dates moved would look active, and end its own
      // snooze.
      sources: snapshot.sources.map((source) =>
        source.problem || source.lastSuccessAt === null
          ? source
          : { ...source, lastSuccessAt: source.lastSuccessAt + now() - startedAt }
      ),
    };
  };
}

/** What the settings read from the database. The views do not: they have the snapshot. */
function fillSettings(stores: Stores, demo: Demo, now: number): void {
  const { snapshot, sources, leftOut } = demo;
  for (const { id, baseUrl, owners, me, rights } of sources) {
    const { kind, name } = snapshot.sources.find((source) => source.id === id)!;
    // In an empty database, it is given the identifier it has in the snapshot.
    stores.sources.add({
      kind,
      name,
      baseUrl,
      publicUrl: baseUrl,
      everyMinutes: 10,
      warnDays: 30,
      addedAt: now,
      owners,
      sealToken: () => new Uint8Array(), // there is none
    });
    stores.sources.saveRun(id, { me, rights });

    const toForge = (repo: Pick<Repo, 'id' | 'owner' | 'name'>): ForgeRepo => ({
      forgeId: repo.id.slice(repo.id.indexOf('/') + 1),
      owner: owners.find(({ login }) => login === repo.owner) ?? { login: repo.owner, kind: 'org' },
      name: repo.name,
      archived: false,
      fork: false,
      createdAt: now,
      canAdmin: false,
      canMerge: false,
      branch: null,
    });
    const own = snapshot.repos.filter(({ sourceId }) => sourceId === id);
    const listed = own.filter(({ follow }) => follow !== 'elsewhere');
    const outside = own.filter(({ follow }) => follow === 'elsewhere');
    const others = leftOut.filter(({ sourceId }) => sourceId === id);
    stores.forge.saveRepos(id, [
      ...listed.map(toForge),
      ...others.map((repo) => ({ ...toForge(repo), archived: repo.archived, fork: repo.fork })),
    ]);
    stores.forge.saveOutside(id, outside.map(toForge));
    for (const repo of listed) {
      stores.forge.replaceItems(repo.id, [], now); // read
      if (!repo.readable) stores.forge.setReadable(repo.id, false);
    }
    for (const { id, pinned } of own) if (pinned) stores.forge.choose(id, { pinned });
    for (const { id, follow } of others) stores.forge.choose(id, { follow });
  }
}
