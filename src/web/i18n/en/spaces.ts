import type { spaces as fr } from '../fr/spaces.ts';

export const spaces: typeof fr = {
  'settings.tab.spaces': 'Spaces',
  'spaces.description': 'Group your repositories, to look at one part at a time.',
  'spaces.title': 'My spaces',
  'spaces.none':
    'A space is a group of repositories, such as “Home” and “Work”: a filter then appears at the top of the pages.',
  'spaces.new': 'Name of the new space',
  'spaces.create': 'Create',
  'spaces.full': 'Eight spaces at most: delete one to create another.',
  'spaces.name.empty': 'Enter a name.',
  'spaces.name.taken': 'This name is already taken.',
  'spaces.gone': 'This space no longer exists: it was deleted elsewhere.',
  'spaces.repos': { one: '{count} repository', other: '{count} repositories' },
  'spaces.repos.label': '{repos} in {space}',
  'spaces.up': 'Move {space} up',
  'spaces.down': 'Move {space} down',
  'spaces.rename': 'Rename',
  'spaces.rename.field': 'New name of {space}',
  'spaces.save': 'Save',
  'spaces.cancel': 'Cancel',
  'spaces.delete': 'Delete',
  'spaces.delete.title': 'Delete the space {space}?',
  'spaces.delete.body':
    'Its repositories are not touched: they stay under “All”, or go back to the space of their owner. You will have to group them again.',
  'spaces.owners': 'Owners',
  'spaces.owners.help':
    'The space chosen here applies to every repository of the owner, unless you choose otherwise in Repositories.',
  'spaces.owner': 'Space of {owner}',
  'spaces.repo': '{repo}: space',
  'spaces.repo.auto': 'Owner’s space ({space})',
  'spaces.repo.no_space': 'No space',
  'spaces.repo.none': 'none',
};
