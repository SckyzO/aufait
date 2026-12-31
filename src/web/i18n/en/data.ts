import type { data as french } from '../fr/data.ts';

export const data: typeof french = {
  'settings.tab.data': 'Data',
  'data.description': 'Export the settings, erase what was collected, follow the collections.',
  'data.demo': 'In the demonstration, nothing is exported, imported or erased.',
  'data.cancel': 'Cancel',

  'data.file.title': 'Export and import',
  'data.file.holds':
    'The file holds the settings, the spaces and the choices made for each repository, with names of repositories and accounts.',
  'data.file.without':
    'It holds no token, no password, no heartbeat address, no snooze and no hidden ticket.',
  'data.export': 'Export',
  'data.import': 'File to import',
  'data.import.help': '1\u00a0MB at most. Nothing changes before it is confirmed.',
  'data.import.ask': 'Replace the settings?',
  'data.import.body':
    '“{file}” replaces the settings, the spaces and the choices for the repositories. What stays: the sources and their tokens, the password, the heartbeat address, the snoozes and the hidden tickets.',
  'data.import.confirm': 'Replace',
  'data.import.done': 'File imported.',
  'data.import.ignored': { one: '{count} setting ignored.', other: '{count} settings ignored.' },
  'data.import.waiting': {
    one: '{count} repository not known here yet: its choice waits for it.',
    other: '{count} repositories not known here yet: their choices wait for them.',
  },
  'data.import.invalid':
    'This file is not an export of aufait, or it is damaged. Nothing has changed.',
  'data.import.large': 'This file is larger than 1\u00a0MB. Nothing has changed.',

  'data.erase.title': 'Erase what was collected',
  'data.erase.help':
    'The repositories, the tickets and the log of the collections are erased, then all is read again. The sources, the settings, the spaces, the choices for the repositories and the password stay.',
  'data.erase': 'Erase',
  'data.erase.ask': 'Erase what was collected?',
  'data.erase.body':
    'The snoozes and the hidden tickets are lost for good. The repositories and the tickets come back by themselves at the next reading.',
  'data.erase.paused': 'A paused source is only read again once resumed.',
  'data.erase.done': 'Erased. The reading starts again.',
  'data.erase.done.idle': 'Erased.',

  'data.log.title': 'Log of the collections',
  'data.log.help':
    'The tickets stored are all those that a collection wrote, readings made again included, even without any change. The calls are those counted in the allowance: an answer of GitHub saying that nothing changed is not one.',
  'data.log.source': 'Source',
  'data.log.table': 'Collections',
  'data.log.none': 'No collection yet.',
  'data.log.problem': 'The log could not be loaded',
  'data.log.started': 'Started',
  'data.log.duration': 'Duration',
  'data.log.result': 'Result',
  'data.log.ok': 'Succeeded',
  'data.log.repos': 'Repositories listed',
  'data.log.items': 'Tickets stored',
  'data.log.calls': 'Calls',
  'data.log.calls.value': '{graphql} GraphQL, {rest} REST, {searches} searches',
  'data.log.instant': '< 1\u00a0s',
  'data.log.seconds': '{seconds} s',
  'data.log.minutes': '{minutes} min {seconds} s',
};
