import { createDemo } from '../demo/dataset.ts';
import type { Snapshot } from '../shared/model.ts';
import type { Stores } from './db/stores.ts';
import type { Env } from './env.ts';

/** Fills `stores`, which must be in memory, and gives what stands for the collection. */
export function startDemo(
  variant: Exclude<Env['demo'], 'off'>,
  stores: Stores,
  now: () => number
): () => Snapshot {
  const startedAt = now();
  const { snapshot, marks, visit } = createDemo(startedAt, variant);
  stores.marks.restore(marks);
  stores.visit.set(visit);

  // Only the sources follow the clock, as if they were still being read: otherwise they would all
  // be late after two hours. An item whose dates moved would look active, and end its own snooze.
  return () => ({
    ...snapshot,
    sources: snapshot.sources.map((source) =>
      source.problem || source.lastSuccessAt === null
        ? source
        : { ...source, lastSuccessAt: source.lastSuccessAt + now() - startedAt }
    ),
  });
}
