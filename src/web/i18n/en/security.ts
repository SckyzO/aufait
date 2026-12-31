import type { security as french } from '../fr/security.ts';

export const security: typeof french = {
  'settings.tab.security': 'Security',
  'security.description': 'The password, and the sessions open elsewhere.',
  'security.proxy': 'Sign-in is set up in the proxy in front of aufait.',
  'security.demo': 'The demonstration has no password.',

  'security.password.title': 'Change the password',
  'security.password.help': 'Every other session will be closed. This one will stay open.',
  'security.current': 'Current password',
  'security.next': 'New password',
  'security.again': 'New password, again',
  'security.again.different': 'This is not the same new password.',
  'security.submit': 'Change the password',
  'security.done': 'Password changed. The other sessions are closed.',

  'security.others.title': 'Other sessions',
  'security.others': {
    one: '{count} other session is open.',
    other: '{count} other sessions are open.',
  },
  'security.others.none': 'No other session is open.',
  'security.others.help':
    'aufait does not record the browser or the address of a session: it can only tell how many there are.',
  'security.others.close': 'Close the other sessions',
  'security.others.closed': 'The other sessions have been closed.',
  'security.others.confirm': 'Close the other sessions?',
  'security.others.confirm.body':
    'The other devices will need the password to sign in again. This session stays open, and no setting changes.',
  'problem.sessions': 'Sessions not loaded',
};
