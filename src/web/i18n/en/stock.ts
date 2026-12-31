import type { stock as fr } from '../fr/stock.ts';

export const stock: typeof fr = {
  'backlog.title': 'Backlog',
  'backlog.problem': 'Backlog not loaded',

  'backlog.box.open': 'Open tickets',
  'backlog.box.asleep': 'Sleeping',
  'backlog.delta': '{change} over {count} weeks',
  'backlog.delta.none': 'steady over {count} weeks',
  'backlog.period': 'over {count} weeks',
  'backlog.share': 'share of the backlog',
  'backlog.part.active': 'Active',
  'backlog.part.asleep': 'Sleeping',
  'backlog.asleep.since': {
    one: 'without activity for {count} day',
    other: 'without activity for {count} days',
  },

  'backlog.line.title': 'Backlog over time',
  'backlog.line.desc': 'Open tickets at the end of each week, without bots',
  'backlog.line.date': 'On',

  'backlog.grid.title': 'Open tickets by repository',
  'backlog.grid.title.top': 'The {count} repositories with the most open tickets',
  'backlog.grid.desc': 'By last activity',
  'backlog.grid.repo': 'Repository',
  'backlog.grid.cell': '{cell}: {count}',
  'backlog.grid.fixed': {
    one: 'These ages are fixed. A ticket is “asleep” after {count} day without activity.',
    other: 'These ages are fixed. A ticket is “asleep” after {count} days without activity.',
  },
  'backlog.grid.others': {
    one: '{count} ticket is in another repository.',
    other: '{count} tickets are in other repositories.',
  },
  'backlog.grid.all': 'All the repositories',
  'backlog.grid.legend.0': 'none',
  'backlog.grid.legend.1': '1 or 2',
  'backlog.grid.legend.3': '3 or 4',
  'backlog.grid.legend.5': '5 and more',
  'backlog.age.lt_1w': '< 1\u00a0w',
  'backlog.age.w1_4': '1–4\u00a0w',
  'backlog.age.m1_3': '1–3\u00a0m',
  'backlog.age.m3_6': '3–6\u00a0m',
  'backlog.age.gt_6m': '> 6\u00a0m',

  'backlog.asleep.desc': {
    one: 'Oldest first, without activity for {count} day',
    other: 'Oldest first, without activity for {count} days',
  },
  'backlog.asleep.snoozed': 'Snoozed tickets are still counted, but are not in this list.',
  'backlog.asleep.all_snoozed': 'Every sleeping ticket is snoozed',
  'backlog.asleep.all': 'See all ({count})',
  'backlog.asleep.none': 'No sleeping ticket',
};
