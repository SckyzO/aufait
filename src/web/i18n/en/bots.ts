import type { bots as fr } from '../fr/bots.ts';

export const bots: typeof fr = {
  'bots.title': 'Bots',
  'bots.desc': 'The automatic updates, apart so that they do not drown the rest.',
  'bots.ready': 'Ready',
  'bots.waiting': 'Waiting',
  'bots.ready.help': 'no failing CI, no conflict',
  'bots.failed.help': 'the CI failed',
  'bots.waiting.help': 'no answer from the CI, or a conflict',
  'bots.table': 'By repository',
  'bots.table.desc': 'Repositories with a failure first',
  'bots.repo': 'Repository',
  'bots.none': 'No update waiting',
  'bots.unknown': 'No update known',
  'problem.bots': 'The bots page could not be loaded',
};
