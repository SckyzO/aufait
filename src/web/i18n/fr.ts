/** Every other language has to satisfy this type: a missing key breaks the build. */
export type Dictionary = typeof fr;

export const fr = {
  'reason.review_requested': 'Revue demandée',
  'reason.assigned': 'Assigné à toi',
  'reason.mentioned': 'On t’a mentionné',
  'reason.replied': 'On t’a répondu',
  'reason.no_reply': 'Attend ta réponse',
  'reason.changes_requested': 'Modifications demandées',
  'reason.ci_failed': 'CI en échec',
  'reason.conflict': 'En conflit',
  'reason.ready': 'Prête à fusionner',

  'state.todo': 'À toi',
  'state.ci_failed': 'CI en échec',
  'state.watch': 'À surveiller',
  'state.open': 'Ouvert, sans urgence',
  'state.calm': 'Rien d’ouvert',

  'repoReason.todo': { one: '{count} action attendue', other: '{count} actions attendues' },
  'repoReason.ci_failed': 'CI en échec',
  'repoReason.pr_blocked': {
    one: '{count} PR bloquée par la CI',
    other: '{count} PR bloquées par la CI',
  },
  'repoReason.bot_failed': {
    one: '{count} mise à jour de robot en échec',
    other: '{count} mises à jour de robots en échec',
  },
  'repoReason.idle': {
    one: '{count} ticket sans activité depuis 3 mois',
    other: '{count} tickets sans activité depuis 3 mois',
  },

  repos: { one: '{count} dépôt', other: '{count} dépôts' },

  'error.unauthorized': 'Ta session a expiré. Reconnecte-toi.',
  'error.invalid_input': 'Le serveur a refusé cette valeur.',
  'error.not_found': 'Introuvable. Recharge la page.',
  'error.throttled': 'Trop d’essais. Réessaie {wait}.',
  'error.unsupported_media_type': 'Le serveur n’a pas compris la demande. Recharge la page.',
  'error.internal': 'Erreur du serveur. Le journal du conteneur en donne la cause.',
  'error.unreachable': 'Le serveur ne répond pas. Vérifie qu’il est démarré, puis réessaie.',

  password: 'Mot de passe',
  'password.missing': 'Saisis ton mot de passe.',

  'login.title': 'Connexion',
  'login.submit': 'Se connecter',
  'login.wrong': 'Mot de passe incorrect.',
  'login.proxy.title': 'Connexion par le proxy',
  'login.proxy.body':
    'Cette instance délègue la connexion à un proxy, qui ne t’a pas identifié. Ouvre-la par l’adresse du proxy. Si c’est déjà le cas, vérifie AUTH_PROXY_HEADER et AUTH_PROXY_FROM.',
  logout: 'Se déconnecter',

  'setup.title': 'Installation',
  'setup.description': 'Choisis la langue et le mot de passe de cette instance.',
  'setup.code': 'Code d’installation',
  'setup.code.help':
    'Il est écrit dans le journal du conteneur et change à chaque démarrage. Pour le lire\u00a0: docker logs <nom du conteneur>',
  'setup.code.missing': 'Saisis le code écrit dans le journal du conteneur.',
  'setup.code.wrong':
    'Code incorrect. Reprends le dernier code du journal\u00a0: il change à chaque démarrage.',
  'setup.password.help': '{min} caractères au moins.',
  'setup.password.short': 'Mot de passe trop court\u00a0: il faut {min} caractères au moins.',
  'setup.submit': 'Installer',

  'settings.title': 'Réglages',
  'settings.description': 'Chaque changement est enregistré aussitôt.',
  'settings.reset': 'Rétablir les défauts',
  'settings.reset.label': 'Rétablir les défauts\u00a0: {section}',
  'settings.general': 'Général',
  'settings.language': 'Langue',
  'settings.language.help':
    'Par défaut, celle du navigateur, ou l’anglais si elle n’est pas disponible.',
  'settings.language.auto': 'Navigateur',
  'settings.weeks': 'Période par défaut',
  'settings.weeks.help': 'La durée que couvrent les graphiques.',
  'settings.weeks.option': { one: '{count} semaine', other: '{count} semaines' },
  'settings.appearance': 'Apparence',
  'settings.sidebar': 'Barre latérale',
  'settings.sidebar.help': 'Sur un petit écran, elle devient un menu.',
  'settings.sidebar.open': 'Ouverte',
  'settings.sidebar.collapsed': 'Réduite',

  'problem.start': 'Impossible d’ouvrir aufait',
  'problem.settings': 'Réglages non chargés',
  'problem.save': 'Changement non enregistré',
  'problem.logout': 'Déconnexion impossible',
};
