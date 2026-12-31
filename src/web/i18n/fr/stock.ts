export const stock = {
  'backlog.title': 'Stock',
  'backlog.problem': 'Stock non chargé',

  'backlog.box.open': 'Tickets ouverts',
  'backlog.box.asleep': 'Endormis',
  'backlog.delta': '{change} en {count} semaines',
  'backlog.delta.none': 'stable en {count} semaines',
  'backlog.period': 'en {count} semaines',
  'backlog.share': 'part du stock',
  'backlog.part.active': 'Actifs',
  'backlog.part.asleep': 'Endormis',
  'backlog.asleep.since': {
    one: 'sans activité depuis {count} jour',
    other: 'sans activité depuis {count} jours',
  },

  'backlog.line.title': 'Évolution du stock',
  'backlog.line.desc': 'Tickets ouverts à la fin de chaque semaine, hors robots',
  'backlog.line.date': 'Au',

  'backlog.grid.title': 'Tickets ouverts par dépôt',
  'backlog.grid.title.top': 'Les {count} dépôts qui ont le plus de tickets ouverts',
  'backlog.grid.desc': 'Selon leur dernière activité',
  'backlog.grid.repo': 'Dépôt',
  'backlog.grid.cell': '{cell}\u00a0: {count}',
  'backlog.grid.fixed': {
    one: 'Ces tranches sont fixes. Un ticket est «\u00a0endormi\u00a0» après {count} jour sans activité.',
    other:
      'Ces tranches sont fixes. Un ticket est «\u00a0endormi\u00a0» après {count} jours sans activité.',
  },
  'backlog.grid.others': {
    one: '{count} ticket est dans un autre dépôt.',
    other: '{count} tickets sont dans d’autres dépôts.',
  },
  'backlog.grid.all': 'Voir tous les dépôts',
  'backlog.grid.legend.0': 'aucun',
  'backlog.grid.legend.1': '1 ou 2',
  'backlog.grid.legend.3': '3 ou 4',
  'backlog.grid.legend.5': '5 et plus',
  'backlog.age.lt_1w': '< 1\u00a0s',
  'backlog.age.w1_4': '1–4\u00a0s',
  'backlog.age.m1_3': '1–3\u00a0m',
  'backlog.age.m3_6': '3–6\u00a0m',
  'backlog.age.gt_6m': '> 6\u00a0m',

  'backlog.asleep.desc': {
    one: 'Les plus anciens d’abord, sans activité depuis {count} jour',
    other: 'Les plus anciens d’abord, sans activité depuis {count} jours',
  },
  'backlog.asleep.snoozed':
    'Les tickets reportés restent comptés, mais ne sont pas dans cette liste.',
  'backlog.asleep.all_snoozed': 'Tous les tickets endormis sont reportés',
  'backlog.asleep.all': 'Tout voir ({count})',
  'backlog.asleep.none': 'Aucun ticket endormi',
};
