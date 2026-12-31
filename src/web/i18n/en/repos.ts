import type { repos as french } from '../fr/repos.ts';

export const repos: typeof french = {
  'repos.title': 'Repositories',
  'park.problem': 'Repositories not loaded',
  'park.tabs': 'Views of the repositories',
  'park.tab.state': 'State',

  'park.box.look': 'Repositories to look at',
  'park.box.look.of': 'out of {total}',
  'park.asleep': 'Asleep',
  'park.active': 'Active',
  'park.asleep.since': 'no activity for {days} days',
  'park.ages': 'Tickets by their last activity: {ages}',
  // Under five narrow columns: where each age ends. The column says the whole range.
  'park.idle.lt_1w.short': '<1w',
  'park.idle.w1_4.short': '4w',
  'park.idle.m1_3.short': '3m',
  'park.idle.m3_6.short': '6m',
  'park.idle.gt_6m.short': '>6m',

  'park.urgent.title': 'Everything open, most pressing first',
  'park.urgent.all': 'See all ({count})',
  'park.urgent.none': 'Nothing open in any repository',

  'park.ci.title': 'CI by source',
  'park.ci.desc':
    'The default branch of each repository. Others: CI running, no CI, or not followed.',
  'park.ci.caption': 'CI of each source',
  'park.ci.failed': 'Failing',
  'park.ci.green': 'Passing',
  'park.ci.unknown': 'Unknown',
  'park.ci.other': 'Others',
  'park.ci.list': '{source}, CI: {group}',
  'park.ci.state.success': 'Passing',
  'park.ci.state.failure': 'Failing',
  'park.ci.state.pending': 'Running',
  'park.ci.state.none': 'No CI',
  'park.ci.state.unknown': 'Unknown',

  'park.table': 'All repositories',
  'park.col.reason': 'State and reason',
  'park.col.ci': 'CI',
  'park.col.activity': 'Activity',
  'park.filter.state.all': 'All states',
  'park.filter.source': 'Source',
  'park.filter.source.all': 'All sources',
  'park.filter.clear': 'Show all',
  'park.pinned': 'Pinned',

  'park.elsewhere.title': 'Elsewhere',
  'park.elsewhere.desc': 'Repositories that are not followed, where an open ticket involves me.',

  'park.pin': 'Pin',
  'park.hide': 'Hide',
  'park.space.auto': 'Like its owner',
  'park.space.none': 'None',
};
