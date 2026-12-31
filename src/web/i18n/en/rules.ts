import type { rules as french } from '../fr/rules.ts';

export const rules: typeof french = {
  'settings.tab.rules': 'Rules',
  'rules.description': 'When a ticket calls for a nudge, a reply or a clean-up.',
  'rules.delays': 'Delays',
  'rules.days': 'days',
  'rules.days.invalid': 'Enter a whole number of days, from {min} to {max}.',
  'rules.nudge': 'Worth a nudge',
  'rules.nudge.help': 'A ticket waiting for this many days is worth a nudge.',
  'rules.reply': 'Reply due',
  'rules.reply.help':
    'On repositories you administer, a ticket you have not answered after this delay waits for you.',
  'rules.watch': 'Repository to watch',
  'rules.watch.help': 'A ticket idle for this many days flags its repository.',
  'rules.asleep': 'Ticket asleep',
  'rules.asleep.help': 'A ticket idle for this many days is asleep.',
  'rules.who': 'What counts as mine',
  'rules.teamReviews': 'A review asked of my team is asked of me',
  'rules.teamReviews.help': 'It then shows in "Needs action".',
  'rules.botNames': 'Bot accounts',
  'rules.botNames.help':
    'Their tickets leave the lists and move to Bots. Enter or a comma adds a name.',

  'show.description': 'What the Overview page shows.',
  'show.blocks': 'What is shown',
  'show.boxes': 'Figures at the top',
  'show.panels': 'Blocks',
  'show.todo_list': '"Needs action" list',
  'show.flow': 'Opened and closed per week',
  'show.none': 'Everything is hidden',
  'show.none.link': 'Choose what to show',

  'settings.home': 'Home page',
  'settings.home.help': 'The one that opens when you arrive.',
};
