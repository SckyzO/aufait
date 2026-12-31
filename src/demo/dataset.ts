/**
 * A fictional raw snapshot: it goes through the same rules as a real forge.
 *
 * Nothing here reads the clock, and the random draws restart at each call, so
 * the same arguments always give the same data.
 */
import type {
  CiState,
  HumanAct,
  Item,
  Mark,
  PullState,
  Repo,
  Snapshot,
  SourceStatus,
  Visit,
} from '../shared/model.ts';
import type { OwnerMode, RepoChoice, SourceView } from '../shared/sources.ts';

type Variant = 'normal' | 'empty' | 'late';
type Size = { repos: number; items: number }; // items: open ones by people
/** What only the settings show of a source. Its links lead to `baseUrl`. */
type SourceSettings = Pick<SourceView, 'id' | 'baseUrl' | 'me' | 'rights' | 'owners'>;
/** A repository that the token reads and that no view shows. */
type LeftOut = Pick<Repo, 'id' | 'sourceId' | 'owner' | 'name'> & {
  archived: boolean;
  fork: boolean;
  follow: RepoChoice['follow'];
};
type Demo = {
  snapshot: Snapshot;
  marks: Mark[];
  visit: Visit;
  sources: SourceSettings[];
  leftOut: LeftOut[];
};

const DEFAULT_SIZE: Size = { repos: 100, items: 146 };
const DAY = 86_400_000;
const MINUTE = 60_000;

const ME = 'rowan-ashby';
const COLLEAGUES = ['odalys-ferrer', 'tobiasrenn', 'priya-venkat', 'mkvalheim', 'adaeze-obi'];
const STRANGERS = [
  'quietotter',
  'lucasbrandt',
  'hana-mori',
  'fennec42',
  'jvdmeer',
  'saltandpixel',
  'nbarzani',
  'kettlewhistle',
  'ines-carvalho',
  'grumpyheron',
];
const BOTS = ['upkeep-bot', 'release-bot'];

const GITHUB = 'https://github.example.com';
const FORGE = 'https://forge.example.com';

// In each group the first names are the busy ones.
const PERSONAL =
  `quillfern pantry-ledger mosswire kettle-cron tin-whistle paperkite larder-sync dovetail-cli
  ferry-backup inkwell-theme thimble sprig-lint porchlight-dns cobble-ui marmalade-ssg nettle-probe
  hearthstone-dash wickerbasket sundial-ics pebble-queue foxglove-exporter teaspoon-cache
  bramble-proxy oriel-icons skein-migrate damson-mailer rushlight plover-feed gatepost-auth
  scullery-scripts cinder-logs dotfiles-attic tallow-pdf burrow-tunnel limewash-css acorn-config
  finch-notify hawser-deploy yarrow-docs button-jar trellis-forms saddlebag snowdrop-i18n
  apple-crate-ansible minnow-kv lanternfish gorse-bench woolgather sidings clothes-peg
  attic-server-notes advent-puzzles`.split(/\s+/);
const WORK =
  `checkout-service billing-worker customer-portal infra-modules api-gateway design-tokens
  mobile-shell reporting-jobs search-indexer onboarding-flow notification-hub audit-trail
  data-exports feature-switches internal-handbook load-tests sso-bridge invoice-templates
  status-page release-tooling support-console warehouse-sync style-guide legacy-importer`.split(
    /\s+/
  );
const HOME = `basement-stacks media-shelf heating-schedule photo-sorter router-config recipe-box
  garden-sensors family-calendar backup-reports printer-queue mail-rules wiki-pages
  energy-meter book-catalogue kiosk-screen old-blog scratchpad`.split(/\s+/);
const UPSTREAM = ['brackenworks/orchard-orm', 'brackenworks/orchard-docs', 'saltmarsh-io/gullet'];
const ELSEWHERE = [
  'oakmere-labs/tessellate',
  'bluefen-collective/reedpipe',
  'copperbeech/almanac-js',
  'driftwood-hq/samphire',
];
// The page of the settings has one of each kind to show: archived, a fork, hidden, not mine.
const LEFT_OUT: [path: string, fields?: Partial<LeftOut>][] = [
  [`${ME}/old-homepage`, { archived: true }],
  [`${ME}/orchard-orm`, { fork: true }],
  ['fernhollow/intranet-2019', { archived: true }],
  ['fernhollow/all-hands-slides', { follow: 'hidden' }],
  ['brackenworks/orchard-website'],
];
const PINNED = ['quillfern', 'checkout-service', 'basement-stacks'];
// Calm repositories, so that nothing to do hides their state.
const CI: Record<string, CiState> = {
  'porchlight-dns': 'failure',
  'load-tests': 'failure',
  'photo-sorter': 'failure',
  'mobile-shell': 'pending',
  sidings: 'none',
  scratchpad: 'none',
  'attic-server-notes': 'none',
  'sso-bridge': 'unknown',
  'legacy-importer': 'unknown',
};
const UNREADABLE = 'legacy-importer';

const ISSUE_TITLES = [
  'Sync stops halfway when the network drops for a few seconds',
  'Dark theme: table headers are unreadable',
  'Memory grows steadily after a few days of uptime',
  'Allow reading the token from a file instead of an environment variable',
  'Dates are off by one day for users west of Greenwich',
  'The container exits silently when the data directory is read-only',
  'Document how to run behind a reverse proxy with a sub-path',
  'Search ignores accented characters',
  'Upgrade from the previous major loses custom columns',
  'Add a dry-run flag to the cleanup command',
  'Login page flickers white before the theme loads',
  'CSV import rejects files saved by spreadsheet tools with a BOM',
  'Healthcheck reports healthy while the database is locked',
  'Keyboard focus is lost after closing the side panel',
  'Retries hammer the server when it answers 429',
  'Support IPv6 addresses in the allow list',
  'Pagination skips one entry between two pages',
  'Error message does not say which setting is wrong',
  'ARM build is missing from the latest release',
  'Make the sync interval configurable',
  'Long names push the action buttons off screen on phones',
  'Webhook signature check fails with non-ASCII payloads',
  'Export should keep the current filters',
  'Crash on startup when the config file is empty',
  'Notifications are sent twice after a restart',
  'Offer a light-weight image without the bundled fonts',
  'Sorting by size treats 10 MB as smaller than 9 MB',
  'Session expires while I am still typing',
  'Clarify the licence of the bundled icons',
  'Scheduled job runs twice on the night the clocks change',
  'Copy button copies a trailing newline',
  'Cannot use a password that contains a percent sign',
  'Progress bar stays at 99% on large uploads',
  'Metrics endpoint exposes the full file path',
  'French translation has leftover English strings',
  'Let me pin items to the top of the list',
  'First run takes minutes on a slow disk, with no feedback',
  'Screen reader announces icon buttons as "button"',
  'Time zone setting is ignored by the weekly summary',
  'Command line help lists an option that no longer exists',
  'Backups are not rotated when the clock jumps backwards',
  'Zero results should suggest clearing the filters',
  'Very large folders make the first scan time out',
  'Allow more than one notification target',
  'Printing a report cuts the last column',
  'Feature request: undo for bulk delete',
  'Logs are flooded with deprecation warnings',
  'Autocomplete covers the field I am filling in',
  'Restore from backup fails across two different versions',
  'Read the user agent from the configuration',
  'Upload silently truncates files larger than 2 GB',
  'The sidebar forgets whether it was collapsed',
  'Allow a custom path prefix for all routes',
  'Relative dates say "in 0 minutes" right after saving',
  "Two tabs overwrite each other's settings",
  'The scheduler skips the job on the last day of the month',
  'Ship a systemd unit with the release',
  'Tooltips stay on screen after scrolling',
  'Cannot delete an account that still owns a shared folder',
  'The API returns 500 instead of 404 for a missing record',
  'Add a read-only role for auditors',
  'Charts are blank when printing',
  'Import stops at the first bad row without saying which one',
  'Drag and drop does not work on tablets',
  'Let the cache size be limited',
  'Umlauts are mangled in downloaded file names',
  'Startup fails when the hostname contains an underscore',
  'The "remember me" box does nothing',
  'Provide checksums for release archives',
  'Filters reset when using the browser back button',
  'High CPU while idle with the file watcher enabled',
  'Email links point to localhost',
  'Offer an option to disable animations entirely',
  'Week numbers disagree with the calendar app',
  'Deleted items still show up in search results',
  'The confirmation dialog can be submitted twice',
  'Support client certificates for outgoing requests',
  'Database file keeps growing after deleting data',
  'Markdown tables render without borders',
  'The update check runs even when turned off',
  'Allow sorting by last modification',
  'Phone keyboard covers the save button',
  'Redirect loop when the public URL has a trailing slash',
  'Attachments lose their original timestamps',
  'The queue stalls after one failed job',
  'Add an option to anonymise logs before sharing them',
  'High-contrast mode hides the selected tab',
  'Currency symbol is placed wrong for some locales',
  'The installer assumes bash is in /bin',
  'Exported calendar entries are all marked as busy',
  'Cannot reorder items with the keyboard',
  'Rate limit is shared between all users',
  'Thumbnails are rotated incorrectly',
  'Settings import accepts an unknown version',
  'The daily digest is sent even when empty',
  'Reconnect after the database server restarts',
  'Tags with spaces are split in two',
  'Publish the API description alongside the docs',
  'A cancelled export still writes a partial file',
  'The disk usage figure ignores hidden folders',
  'Autosave overwrites a newer version from another device',
  'Offer a way to test notification settings',
  'Clicking a row selects its text instead of opening it',
  'The proxy strips the header used for sign-in',
  'Old sessions are never purged',
  'Search is slow with more than ten thousand entries',
  'Errors during background tasks are never shown',
  'Let me choose the first day of the week',
  'Scroll jumps to the top when data refreshes',
  'Release notes link leads to a 404',
  'Uploads fail behind a proxy with a small body limit',
  'The counter in the tab title does not update',
  'Make it possible to exclude folders by pattern',
  'Signing out in one tab leaves the others signed in',
  'Temporary files are left behind after a crash',
  'Numbers in the report are not aligned',
  'Allow a custom certificate authority',
  'The mobile menu cannot be closed with the back gesture',
  'Zip download of a folder with symlinks loops forever',
  'Archived projects still send reminders',
];
const PR_TITLES = [
  'Retry with exponential backoff and jitter',
  'Cache parsed templates between requests',
  'Replace the hand-written date parsing with the platform API',
  'Add an ARM64 build to the release workflow',
  'Keep scroll position when going back to the list',
  'Validate the configuration before opening the port',
  'Split the settings screen into sections',
  'Stream large exports instead of building them in memory',
  'Fix the race between two concurrent syncs',
  'Add German translation',
  'Run the container as a non-root user',
  'Drop support for the oldest runtime version',
  'Show which filter hides every result',
  'Batch database writes during the first import',
  'Document the backup and restore procedure',
  'Escape titles in the generated feed',
  'Return a clear error when the token has expired',
  'Make the health endpoint check the database',
  'Move inline styles out to satisfy a strict content policy',
  'Add keyboard shortcuts for the common actions',
  'Index the columns used by the search',
  'Respect the reduced motion preference',
  'Close file handles when a scan is cancelled',
  'Pin the base image by digest',
  'Cover the retry logic with tests',
  'Accept both hours and minutes in durations',
  'Sort versions numerically',
  'Hide secrets from the debug log',
  'Rewrite the installation guide for first-time users',
  'Remove the unused legacy endpoint',
  'Add a read-only mode for demonstrations',
  'Replace polling with server-sent events',
  'Make table columns resizable',
  'Verify release archives with a checksum',
  'Handle 429 responses by honouring Retry-After',
  'Extract the storage layer behind a small interface',
  'Add an end-to-end test for the sign-in flow',
  'Prevent double submission of forms',
  'Support a path prefix behind a reverse proxy',
  'Purge expired sessions on startup',
  "Format numbers with the reader's locale",
  'Trap focus inside dialogs',
  'Write files atomically to survive a crash',
  'Lazy-load the charting code',
  'Add structured logs with a request identifier',
  'Fail fast when a required setting is missing',
  'Reduce the image size with a multi-stage build',
  'Show progress during long imports',
  'Normalise paths before comparing them',
  'Add a migration for the new tags table',
  'Warn when the clock of the server drifts',
  'Allow the port to be set from the environment',
  'Clean up temporary files on shutdown',
  'Make error pages readable without scripts',
  'Debounce the search field',
  'Use a single source of truth for the version number',
  'Add dark variants of the screenshots',
  'Refuse to start against a newer database',
  'Group notifications sent within a minute',
  'Explain the permissions the token needs',
];
const BOT_TITLES = [
  'Update the minor-and-patch group with 4 updates',
  'Update base image to the latest digest',
  'Refresh the lockfile',
  'Update the continuous integration actions',
  'Prepare the next patch release',
  'Update the linter and formatter group',
];

// Items created or closed per week, this week first: one is a holiday, one a rush.
const HISTORY = [4, 19, 8, 1, 7, 9, 5, 8, 7, 6, 9, 7, 8, 6, 5, 7, 8, 6, 4, 7, 6, 5, 8, 6, 7, 5];
const HOLIDAY_WEEK = 3;
// Days since the last activity of a quiet ticket, with how often each range occurs.
const AGES: [from: number, to: number, share: number][] = [
  [1.1, 7, 0.26],
  [7, 28, 0.27],
  [28, 90, 0.24],
  [90, 180, 0.12],
  [185, 420, 0.11],
];

function createRandom(seed: number): () => number {
  // mulberry32
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

type Kind = 'personal' | 'work' | 'home' | 'upstream' | 'elsewhere';
type Entry = { repo: Repo; kind: Kind; weight: number; clock: number };
type Draft = {
  type: Item['type'];
  title: string;
  author: string;
  opened: number; // days before the last collection, like every age below
  last?: [days: number, by: string, kind: HumanAct['kind']] | undefined;
  mine?: number; // my last activity
  state?: Item['state'];
  draft?: boolean;
  involved?: boolean;
  assigned?: number;
  mentioned?: number;
  reviewAsked?: number;
  ci?: CiState;
  ciAge?: number;
  conflict?: number;
  changesRequested?: number;
  approved?: number;
  reviewPending?: boolean;
  reviewRequired?: boolean;
};

function sources(now: number, variant: Variant): SourceStatus[] {
  const source = (id: string, name: string, kind: string, age: number): SourceStatus => ({
    id,
    name,
    kind,
    paused: false,
    lastSuccessAt: now - age,
    unreadableRepos: 0,
    problem: null,
    progress: null,
    token: { expiresAt: now + 300 * DAY, expiry: 'ok', approval: false, replacement: null },
  });
  // The identifiers that an empty database gives.
  const forge = source('2', 'Forgejo at home', 'forgejo', 4 * MINUTE);
  return [
    source('1', 'GitHub', 'github', 3 * MINUTE),
    variant === 'late'
      ? { ...forge, lastSuccessAt: now - 11 * DAY, problem: 'unreachable' }
      : forge,
  ];
}

function sourceSettings(): SourceSettings[] {
  const org = (login: string, mode: OwnerMode) => ({ login, kind: 'org' as const, mode });
  return [
    {
      id: '1',
      baseUrl: GITHUB,
      me: ME,
      rights: 'unverifiable',
      owners: [
        { login: ME, kind: 'user', mode: 'all' },
        org('fernhollow', 'all'),
        org('brackenworks', 'involved'),
        org('saltmarsh-io', 'involved'),
      ],
    },
    { id: '2', baseUrl: FORGE, me: ME, rights: 'read_only', owners: [org('rowan', 'all')] },
  ];
}

function leftOut(): LeftOut[] {
  return LEFT_OUT.map(([path, fields], n) => {
    const [owner, name] = path.split('/') as [string, string];
    return {
      id: `${new URL(GITHUB).host}/${9001 + n}`,
      sourceId: '1',
      owner,
      name,
      archived: false,
      fork: false,
      follow: 'auto',
      ...fields,
    };
  });
}

function repositories(count: number, list: SourceStatus[], random: () => number): Entry[] {
  const [github, forge] = list as [SourceStatus, SourceStatus];
  const entry = (kind: Kind, path: string, weight: number): Entry => {
    const source = kind === 'home' ? forge : github;
    const host = source === forge ? FORGE : GITHUB;
    const [owner, name] = path.split('/') as [string, string];
    const own = kind === 'personal' || kind === 'home';
    const clock = source.lastSuccessAt!;
    const state = CI[name] ?? 'success';
    return {
      kind,
      weight,
      clock,
      repo: {
        id: '',
        sourceId: source.id,
        owner,
        name,
        url: `${host}/${owner}/${name}`,
        follow: kind === 'upstream' ? 'mine' : kind === 'elsewhere' ? 'elsewhere' : 'full',
        spaceId: kind === 'work' ? 'work' : kind === 'elsewhere' ? null : 'personal',
        pinned: PINNED.includes(name),
        canAdmin: own,
        canMerge: own || kind === 'work',
        readable: name !== UNREADABLE,
        defaultCi: {
          state,
          at: state === 'none' || state === 'unknown' ? null : clock - (0.02 + random() * 20) * DAY,
        },
      },
    };
  };
  // Busy repositories first, then occasional ones; the rest stay calm.
  const weighted = (index: number, busy: number, some: number, weight: number) =>
    index < busy ? weight : index < busy + some ? 2 : 0;

  const all = [
    ...PERSONAL.map((n, i) => entry('personal', `${ME}/${n}`, weighted(i, 3, 9, 14))),
    ...WORK.map((n, i) => entry('work', `fernhollow/${n}`, weighted(i, 2, 5, 11))),
    ...HOME.map((n, i) => entry('home', `rowan/${n}`, weighted(i, 1, 4, 8))),
    ...UPSTREAM.map((path) => entry('upstream', path, 0)),
    ...ELSEWHERE.map((path) => entry('elsewhere', path, 0)),
  ];
  for (let n = all.length; n < count; n += 1) {
    const name = `${PERSONAL[n % PERSONAL.length]!}-${Math.floor(n / PERSONAL.length)}`;
    all.push(entry('personal', `${ME}/${name}`, 1));
  }
  // The hand-written items need the named repositories: there are never fewer.
  all.forEach((e, n) => {
    e.repo.id = `${new URL(e.repo.url).host}/${101 + n}`;
  });
  return all;
}

export function createDemo(now: number, variant: Variant, size: Size = DEFAULT_SIZE): Demo {
  const random = createRandom(20_240_117);
  const between = (from: number, to: number) => from + random() * (to - from);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;

  const statuses = sources(now, variant);
  const entries = repositories(size.repos, statuses, random);
  const byName = new Map(entries.map((e) => [e.repo.name, e]));

  const weighted = (kinds: Kind[]) => {
    const pool = entries.filter((e) => kinds.includes(e.kind) && e.repo.readable);
    const total = pool.reduce((sum, e) => sum + e.weight, 0);
    return (): Entry => {
      let left = random() * total;
      return pool.find((e) => (left -= e.weight) < 0)!;
    };
  };
  const ownRepo = weighted(['personal', 'home']);
  const workRepo = weighted(['work']);
  const anyRepo = weighted(['personal', 'work', 'home']);

  const titles = (list: string[]) => {
    let next = 0;
    return () => list[next++ % list.length]!;
  };
  const issueTitle = titles(ISSUE_TITLES);
  const prTitle = titles(PR_TITLES);
  const botTitle = titles(BOT_TITLES);
  const titleFor = (type: Item['type']) => (type === 'pr' ? prTitle() : issueTitle());

  const items: { entry: Entry; item: Item }[] = [];

  function add(where: Entry | string, d: Draft): Item {
    const entry = typeof where === 'string' ? byName.get(where)! : where;
    const ago = (days: number) => Math.round(entry.clock - days * DAY);
    const optional = (days: number | undefined) => (days === undefined ? null : ago(days));

    const authorIsMe = d.author === ME;
    const authorIsBot = BOTS.includes(d.author);
    const state = d.state ?? 'open';
    const createdAt = ago(d.opened);
    const [lastAge, lastBy, lastKind] = d.last ?? [d.opened, d.author, 'open'];
    const lag = Math.round(between(2, 12)) * MINUTE;
    const lastHuman: HumanAct | null = authorIsBot
      ? null
      : {
          at: ago(lastAge),
          knownAt: Math.min(ago(lastAge) + lag, entry.clock),
          byMe: lastBy === ME,
          kind: lastKind,
        };
    const myLastAt = optional(
      d.mine ?? (lastHuman?.byMe ? lastAge : authorIsMe ? d.opened : undefined)
    );
    const pr: PullState | null =
      d.type === 'issue'
        ? null
        : {
            ci: {
              state: d.ci ?? 'success',
              at: ago(d.ciAge ?? Math.max(d.opened - 0.01, 0.01)),
            },
            conflictSince: optional(d.conflict),
            changesRequestedAt: optional(d.changesRequested),
            approvedAt: optional(d.approved),
            reviewRequired: d.reviewRequired ?? false,
            reviewPending: d.reviewPending ?? false,
          };
    const dated = [
      createdAt,
      lastHuman?.at,
      myLastAt,
      pr?.ci.at,
      pr?.conflictSince,
      pr?.changesRequestedAt,
      pr?.approvedAt,
      optional(d.assigned),
      optional(d.mentioned),
      optional(d.reviewAsked),
    ];

    const item: Item = {
      id: '',
      repoId: entry.repo.id,
      number: 0,
      type: d.type,
      title: d.title,
      url: '',
      author: d.author,
      authorIsMe,
      authorIsBot,
      involvesMe: d.involved ?? (authorIsMe || myLastAt !== null),
      state,
      draft: d.draft ?? false,
      createdAt,
      updatedAt: Math.max(...dated.filter((date) => typeof date === 'number')),
      closedAt: state === 'open' ? null : lastHuman!.at,
      assignedAt: optional(d.assigned),
      reviewRequest: d.reviewAsked === undefined ? null : { by: 'me', at: ago(d.reviewAsked) },
      mentionedAt: optional(d.mentioned),
      myLastAt,
      lastHuman,
      pr,
    };
    items.push({ entry, item });
    return item;
  }

  const marks: Mark[] = [];
  const snoozed: { item: Item; until: number | null }[] = [];
  const snooze = (item: Item, until: number | null) =>
    snoozed.push({ item, until: until === null ? null : now + until * DAY });

  // Written by hand, one story each: what a visitor reads first.
  function todo(): void {
    add('checkout-service', {
      type: 'pr',
      title: 'Retry the payment webhook with backoff instead of dropping it',
      author: 'odalys-ferrer',
      opened: 2.1,
      reviewAsked: 2,
      involved: true,
      reviewPending: true,
    });
    add('billing-worker', {
      type: 'issue',
      title: 'Nightly export times out on the largest accounts',
      author: 'tobiasrenn',
      opened: 4,
      assigned: 3,
      involved: true,
      last: [3.5, 'priya-venkat', 'message'],
    });
    add('infra-modules', {
      type: 'issue',
      title: 'Certificate renewal: who still owns the old DNS zone?',
      author: 'mkvalheim',
      opened: 9,
      mine: 6,
      mentioned: 0.2,
      last: [0.2, 'mkvalheim', 'message'],
    });
    add('quillfern', {
      type: 'issue',
      title: 'Sync deletes the local copy when the remote folder is renamed',
      author: 'hana-mori',
      opened: 7,
      mine: 6,
      last: [1.2, 'hana-mori', 'message'],
    });
    add('orchard-orm', {
      type: 'issue',
      title: 'Migrations fail on a table name that is a reserved word',
      author: ME,
      opened: 12,
      last: [0.4, 'nbarzani', 'message'],
    });
    add('pantry-ledger', {
      type: 'issue',
      title: '<img src=x onerror=alert(1)> in a folder name runs in the HTML report',
      author: 'fennec42',
      opened: 5,
    });
    add('mosswire', {
      type: 'pr',
      title: 'Add a Podman quadlet example to the documentation',
      author: 'saltandpixel',
      opened: 12,
      reviewPending: true,
    });
    add('tessellate', {
      type: 'pr',
      title: 'Handle empty tiles without dividing by zero',
      author: ME,
      opened: 8,
      changesRequested: 3,
      last: [3, 'lucasbrandt', 'review'],
      reviewPending: true,
    });
    add('kettle-cron', {
      type: 'pr',
      title: 'Parse schedules that cross the daylight saving change',
      author: ME,
      opened: 1.6,
      ci: 'failure',
      ciAge: 0.8,
    });
    add('tin-whistle', {
      type: 'pr',
      title: 'Move the configuration loader to its own module',
      author: ME,
      opened: 9,
      conflict: 4,
    });
    add('paperkite', {
      type: 'pr',
      title: 'Release 2.4: offline mode and faster startup',
      author: ME,
      opened: 2,
      ciAge: 0.9,
    });
    add('design-tokens', {
      type: 'pr',
      title: 'Raise the contrast of disabled controls',
      author: ME,
      opened: 3,
      reviewRequired: true,
      approved: 0.3,
      last: [0.3, 'adaeze-obi', 'review'],
    });
  }

  function newsAndWaiting(): void {
    add('larder-sync', {
      type: 'issue',
      title: 'دعم اللغة العربية: النص يظهر معكوسًا في التقارير',
      author: 'nbarzani',
      opened: 0.3,
    });
    add('quillfern', {
      type: 'issue',
      title: 'Works great on the new single-board computers 🎉 one small warning at boot',
      author: 'grumpyheron',
      opened: 0.6,
    });
    add('api-gateway', {
      type: 'pr',
      title: 'Reject requests larger than the configured limit early',
      author: ME,
      state: 'merged',
      opened: 3,
      last: [0.5, 'priya-venkat', 'close'],
    });
    add('customer-portal', {
      type: 'pr',
      title: 'Show the renewal date on the billing page',
      author: ME,
      opened: 2,
      reviewRequired: true,
      reviewPending: true,
    });
    add('reedpipe', {
      type: 'pr',
      title: 'Stop reconnecting after the server says goodbye',
      author: ME,
      opened: 23,
      reviewPending: true,
    });
    add('gullet', {
      type: 'issue',
      title: 'Proxy settings from the environment are ignored',
      author: ME,
      opened: 33,
    });
    add('mosswire', {
      type: 'issue',
      title: 'Could you support reading feeds behind basic auth?',
      author: 'kettlewhistle',
      opened: 26,
      last: [17, ME, 'message'],
    });
  }

  function snoozedStories(): void {
    snooze(
      add('dovetail-cli', {
        type: 'issue',
        title: 'Idea: a plugin system for custom formatters',
        author: 'lucasbrandt',
        opened: 8,
      }),
      3
    );
    snooze(
      add('reporting-jobs', {
        type: 'issue',
        title: 'Quarterly report rounds totals differently from the invoices',
        author: 'adaeze-obi',
        opened: 14,
        assigned: 6,
        involved: true,
        last: [5, 'adaeze-obi', 'message'],
      }),
      null
    );
  }

  const quietAge = (): number => {
    let left = random();
    const [from, to] = AGES.find(([, , share]) => (left -= share) < 0) ?? AGES[0]!;
    return between(from, to);
  };
  // Nothing opens during the holiday week.
  const openedDaysAgo = (days: number) => (Math.floor(days / 7) === HOLIDAY_WEEK ? days + 7 : days);

  /** Stock that asks nothing of anyone: no reason, no wait, no news. */
  function quiet(): void {
    const age = quietAge();
    const opened = openedDaysAgo(age + between(0.5, 70));
    const roll = random();
    if (roll < 0.45) {
      const entry = workRepo();
      const type = random() < 0.4 ? 'pr' : 'issue';
      const author = pick(COLLEAGUES);
      add(entry, {
        type,
        title: titleFor(type),
        author,
        opened,
        last: [age, pick(COLLEAGUES), 'message'],
        ci: random() < 0.15 ? 'failure' : 'success',
      });
    } else if (roll < 0.85) {
      // My own backlog, in my own repositories.
      const type = random() < 0.12 ? 'pr' : 'issue';
      add(ownRepo(), {
        type,
        title: titleFor(type),
        author: ME,
        opened,
        draft: type === 'pr',
        last: [age, ME, type === 'pr' ? 'commit' : 'message'],
      });
    } else {
      const author = pick(STRANGERS);
      add(ownRepo(), {
        type: 'pr',
        title: prTitle(),
        author,
        opened,
        mine: age + 0.2,
        last: [age, author, 'commit'],
        reviewPending: true,
        ci: random() < 0.3 ? 'failure' : 'success',
      });
    }
  }

  function fresh(): Item {
    return add(ownRepo(), {
      type: 'issue',
      title: issueTitle(),
      author: pick(STRANGERS),
      opened: between(1.1, 2.6),
    });
  }

  if (variant !== 'empty') {
    todo();
    newsAndWaiting();
    snoozedStories();
    for (let n = 0; n < 3; n += 1) {
      add(ownRepo(), {
        type: 'issue',
        title: issueTitle(),
        author: pick(STRANGERS),
        opened: between(0.05, 0.85),
      });
      const author = pick(COLLEAGUES);
      add(workRepo(), {
        type: 'issue',
        title: issueTitle(),
        author,
        opened: between(3, 20),
        last: [between(0.05, 0.85), author, 'message'],
      });
    }
    for (const age of [1.3, 2, 3, 4, 6, 8, 11]) {
      add(ownRepo(), {
        type: 'issue',
        title: issueTitle(),
        author: pick(STRANGERS),
        opened: openedDaysAgo(age + between(2, 30)),
        last: [age, ME, 'message'],
      });
    }
  }
  // Hostile for a layout: one word nothing can break.
  add('cinder-logs', {
    type: 'issue',
    title: `Stack trace ends in ${'org.example.logging.internal.'.repeat(9)}Writer`,
    author: ME,
    opened: 45,
  });
  const [returned] = [fresh(), fresh(), fresh()];
  // Back two hours ago: nothing else would put it in a list.
  if (variant !== 'empty') snooze(returned!, -2 / 24);

  const openByPeople = () =>
    items.filter(({ item }) => item.state === 'open' && !item.authorIsBot).length;
  for (let n = openByPeople(); n < size.items; n += 1) quiet();

  // Automated updates: they have their own box and never ask anything.
  for (const name of ['cobble-ui', 'infra-modules', 'sprig-lint']) {
    add(name, {
      type: 'pr',
      title: botTitle(),
      author: 'upkeep-bot',
      opened: between(1, 6),
      ci: 'failure',
    });
  }
  for (let n = 0; n < 11; n += 1) {
    add(anyRepo(), {
      type: 'pr',
      title: botTitle(),
      author: pick(BOTS),
      opened: between(0.1, 18),
    });
  }

  // Six months of closed work, for the graph.
  HISTORY.forEach((count, week) => {
    for (let n = 0; n < count; n += 1) {
      const entry = anyRepo();
      const type = random() < 0.55 ? 'pr' : 'issue';
      const author = pick([ME, ...COLLEAGUES, ...STRANGERS]);
      // Quiet news: nothing of this closed since my last visit concerns me.
      const closed = week * 7 + between(1.1, 6.9);
      add(entry, {
        type,
        title: titleFor(type),
        author,
        state: type === 'pr' ? 'merged' : 'closed',
        opened: closed + between(0.05, 1),
        last: [closed, author === ME ? ME : pick([ME, author]), 'close'],
      });
    }
  });

  // Two updates that cannot merge yet, without being broken: a CI still running, and a conflict.
  // Added last, so that the draws of all the rest stay the same.
  add('ferry-backup', {
    type: 'pr',
    title: 'Update base image to the latest digest',
    author: 'upkeep-bot',
    opened: 0.2,
    ci: 'pending',
    ciAge: 0.1,
  });
  add('paperkite', {
    type: 'pr',
    title: 'Refresh the lockfile',
    author: 'upkeep-bot',
    opened: 9,
    conflict: 3,
  });

  // Numbers follow the dates of opening, as they do on a forge.
  items.sort((a, b) => a.item.createdAt - b.item.createdAt);
  const numbers = new Map<string, number>();
  for (const { entry, item } of items) {
    const { id, url } = entry.repo;
    const number = (numbers.get(id) ?? Math.floor(between(1, 180))) + Math.floor(between(1, 5));
    numbers.set(id, number);
    item.number = number;
    item.id = `${id}#${number}`;
    const pulls = url.startsWith(FORGE) ? 'pulls' : 'pull';
    item.url = `${url}/${item.type === 'pr' ? pulls : 'issues'}/${number}`;
  }
  for (const { item, until } of snoozed) {
    const snooze = { at: item.updatedAt, until };
    marks.push({ itemId: item.id, snooze, seenAt: null, hiddenAt: null });
  }

  for (const source of statuses) {
    source.unreadableRepos = entries.filter(
      (e) => e.repo.sourceId === source.id && !e.repo.readable
    ).length;
  }

  return {
    snapshot: {
      repos: entries.map((e) => e.repo),
      items: items.map((i) => i.item),
      spaces: [
        { id: 'personal', name: 'Personal' },
        { id: 'work', name: 'Work' },
      ],
      sources: statuses,
    },
    marks,
    // A day ago: "new" tells what an ordinary day brings.
    visit: { reference: now - DAY, lastRequestAt: now - DAY },
    sources: sourceSettings(),
    leftOut: leftOut(),
  };
}
