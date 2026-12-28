import type { Dictionary } from './fr.ts';

export const en: Dictionary = {
  'reason.review_requested': 'Review requested',
  'reason.assigned': 'Assigned to you',
  'reason.mentioned': 'You were mentioned',
  'reason.replied': 'New reply',
  'reason.no_reply': 'Awaiting your reply',
  'reason.changes_requested': 'Changes requested',
  'reason.ci_failed': 'CI failing',
  'reason.conflict': 'Merge conflict',
  'reason.ready': 'Ready to merge',

  'state.todo': 'Needs you',
  'state.ci_failed': 'CI failing',
  'state.watch': 'Keep an eye on',
  'state.open': 'Open, not urgent',
  'state.calm': 'Nothing open',

  'repoReason.todo': { one: '{count} item needs you', other: '{count} items need you' },
  'repoReason.ci_failed': 'CI failing',
  'repoReason.pr_blocked': { one: '{count} PR blocked by CI', other: '{count} PRs blocked by CI' },
  'repoReason.bot_failed': {
    one: '{count} failing bot update',
    other: '{count} failing bot updates',
  },
  'repoReason.idle': {
    one: '{count} ticket idle for 3 months',
    other: '{count} tickets idle for 3 months',
  },

  repos: { one: '{count} repository', other: '{count} repositories' },

  'error.unauthorized': 'Your session has expired. Sign in again.',
  'error.invalid_input': 'The server rejected this value.',
  'error.not_found': 'Not found. Reload the page.',
  'error.throttled': 'Too many attempts. Try again {wait}.',
  'error.unsupported_media_type': 'The server could not read the request. Reload the page.',
  'error.internal': 'Server error. The container log has the details.',
  'error.unreachable': 'The server is not responding. Check that it is running, then try again.',

  password: 'Password',
  'password.missing': 'Enter your password.',

  'login.title': 'Sign in',
  'login.submit': 'Sign in',
  'login.wrong': 'Wrong password.',
  'login.proxy.title': 'Sign in through your proxy',
  'login.proxy.body':
    'This instance leaves sign-in to a proxy, and the proxy did not identify you. Open it at the address of the proxy. If you already did, check AUTH_PROXY_HEADER and AUTH_PROXY_FROM.',
  logout: 'Sign out',

  'setup.title': 'Set up',
  'setup.description': 'Choose the language and the password of this instance.',
  'setup.code': 'Setup code',
  'setup.code.help':
    'It is in the container log and changes at every start. To read it: docker logs <container name>',
  'setup.code.missing': 'Enter the code from the container log.',
  'setup.code.wrong': 'Wrong code. Use the latest one in the log: it changes at every start.',
  'setup.password.help': 'At least {min} characters.',
  'setup.password.short': 'Password too short: use at least {min} characters.',
  'setup.submit': 'Set up',

  'settings.title': 'Settings',
  'settings.description': 'Changes are saved as you make them.',
  'settings.reset': 'Reset to defaults',
  'settings.reset.label': 'Reset to defaults: {section}',
  'settings.general': 'General',
  'settings.language': 'Language',
  'settings.language.help': 'Your browser’s by default, or English if it is not available.',
  'settings.language.auto': 'Browser',
  'settings.weeks': 'Default period',
  'settings.weeks.help': 'How far back the charts go.',
  'settings.weeks.option': { one: '{count} week', other: '{count} weeks' },
  'settings.appearance': 'Appearance',
  'settings.sidebar': 'Sidebar',
  'settings.sidebar.help': 'On a small screen, it becomes a menu.',
  'settings.sidebar.open': 'Open',
  'settings.sidebar.collapsed': 'Collapsed',

  'problem.start': 'aufait could not start',
  'problem.settings': 'Settings not loaded',
  'problem.save': 'Change not saved',
  'problem.logout': 'Could not sign you out',
};
