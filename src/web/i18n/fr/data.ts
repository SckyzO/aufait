export const data = {
  'settings.tab.data': 'Données',
  'data.description': 'Exporter les réglages, effacer ce qui a été collecté, suivre les collectes.',
  'data.demo': 'Dans la démonstration, rien ne s’exporte, ne s’importe ni ne s’efface.',
  'data.cancel': 'Annuler',

  'data.file.title': 'Exporter et importer',
  'data.file.holds':
    'Le fichier contient les réglages, les espaces et les choix faits pour chaque dépôt, avec des noms de dépôts et de comptes.',
  'data.file.without':
    'Il ne contient ni jetons, ni mot de passe, ni adresse de battement, ni reports, ni tickets masqués.',
  'data.export': 'Exporter',
  'data.import': 'Fichier à importer',
  'data.import.help': '1\u00a0Mo au plus. Rien ne change avant confirmation.',
  'data.import.ask': 'Remplacer les réglages\u00a0?',
  'data.import.body':
    '«\u00a0{file}\u00a0» remplace les réglages, les espaces et les choix par dépôt. Restent les sources et leurs jetons, le mot de passe, l’adresse de battement, les reports et les tickets masqués.',
  'data.import.confirm': 'Remplacer',
  'data.import.done': 'Fichier importé.',
  'data.import.ignored': { one: '{count} réglage ignoré.', other: '{count} réglages ignorés.' },
  'data.import.waiting': {
    one: '{count} dépôt pas encore connu ici\u00a0: son choix l’attend.',
    other: '{count} dépôts pas encore connus ici\u00a0: leurs choix les attendent.',
  },
  'data.import.invalid':
    'Ce fichier n’est pas un export d’aufait, ou il est abîmé. Rien n’a changé.',
  'data.import.large': 'Ce fichier dépasse 1\u00a0Mo. Rien n’a changé.',

  'data.erase.title': 'Effacer ce qui a été collecté',
  'data.erase.help':
    'Les dépôts, les tickets et le journal des collectes sont effacés, puis tout est relu. Les sources, les réglages, les espaces, les choix par dépôt et le mot de passe restent.',
  'data.erase': 'Effacer',
  'data.erase.ask': 'Effacer ce qui a été collecté\u00a0?',
  'data.erase.body':
    'Les reports et les tickets masqués sont perdus pour de bon. Les dépôts et les tickets reviennent d’eux-mêmes à la prochaine lecture.',
  'data.erase.paused': 'Une source suspendue ne sera relue qu’à sa reprise.',
  'data.erase.done': 'Effacé. La lecture recommence.',
  'data.erase.done.idle': 'Effacé.',

  'data.log.title': 'Journal des collectes',
  'data.log.help':
    'Les tickets enregistrés sont tous ceux qu’une collecte a écrits, relectures comprises, même sans changement. Les appels sont ceux comptés dans le quota\u00a0: une réponse «\u00a0rien de changé\u00a0» de GitHub n’y est pas.',
  'data.log.source': 'Source',
  'data.log.table': 'Collectes',
  'data.log.none': 'Aucune collecte pour l’instant.',
  'data.log.problem': 'Journal non chargé',
  'data.log.started': 'Début',
  'data.log.duration': 'Durée',
  'data.log.result': 'Résultat',
  'data.log.ok': 'Réussie',
  'data.log.repos': 'Dépôts listés',
  'data.log.items': 'Tickets enregistrés',
  'data.log.calls': 'Appels',
  'data.log.calls.value': '{graphql} GraphQL, {rest} REST, {searches} recherches',
  'data.log.instant': '< 1\u00a0s',
  'data.log.seconds': '{seconds} s',
  'data.log.minutes': '{minutes} min {seconds} s',
};
