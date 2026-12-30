/** What an instance holds against what GitHub finds, item by item, told as numbers. */
import { createSearch, VerifyError, type Found, type SearchOptions } from './github.ts';
import type { Instance } from './read.ts';

export type CompareOptions = Omit<SearchOptions, 'baseUrl'> & {
  /** The address of a forge other than github.com that the token may be sent to. */
  forge?: string;
  /** The name of the source, when there are several. */
  source?: string;
  /** Names the owners, and the items behind the gaps: they may be private. */
  details?: boolean;
  colour?: boolean;
};

type Source = Instance['sources'][number];
type Repo = Instance['repos'][number];
type Item = Instance['items'][number];

type Row = {
  label: string;
  here: Item[];
  there: Found[];
  /** Found in a repository that the instance does not follow in this way. */
  notFollowed: number;
};

const COLUMNS = ['aufait', 'GitHub', 'only aufait', 'only GitHub', 'not followed'];

export async function compare(
  instance: Instance,
  options: CompareOptions
): Promise<{ output: string; code: 0 | 1 }> {
  const source = chooseSource(instance, options.source);
  if (source.lastSuccessAt === null) {
    throw new VerifyError('This source has not finished its first collection: try again after it');
  }
  // The instance says where its forge is, and it may run elsewhere: that alone must not decide
  // where the token of this machine goes.
  const named = options.forge?.replace(/\/+$/, '');
  if (source.baseUrl !== 'https://github.com' && source.baseUrl !== named) {
    throw new VerifyError(
      `This source reads ${source.baseUrl}, not github.com. If the token may go there, set AUFAIT_VERIFY_FORGE to that address`
    );
  }
  const search = createSearch({ ...options, baseUrl: source.baseUrl });

  const host = new URL(source.baseUrl).host;
  const repos = new Map(
    instance.repos.filter(({ id }) => id.startsWith(`${host}/`)).map((repo) => [repo.id, repo])
  );
  const byName = new Map([...repos.values()].map((repo) => [nameOf(repo.owner, repo.name), repo]));
  const items = instance.items.filter(({ repoId }) => repos.has(repoId));
  const byRef = new Map(items.map((item) => [item.ref, repos.get(item.repoId)]));
  // By the identifier first: a renamed repository is found under another name.
  const repoOf = (found: Found) =>
    byRef.get(found.ref) ?? byName.get(nameOf(found.owner, found.repo));

  /** `counts`: whether an item of this repository belongs on this line. */
  function row(
    label: string,
    found: Found[],
    counts: (repo: Repo) => boolean,
    wanted: (item: Item) => boolean
  ): Row {
    const there = found.filter((one) => {
      const repo = repoOf(one);
      // Unknown to the instance: that is a gap, and it stays in.
      return repo === undefined || (repo.sourceId === source.id && counts(repo));
    });
    return {
      label,
      here: items.filter((item) => {
        const repo = repos.get(item.repoId)!;
        return repo.sourceId === source.id && wanted(item) && counts(repo);
      }),
      there,
      notFollowed: found.length - there.length,
    };
  }

  const rows: Row[] = [];
  const shown = (repo: Repo) => repo.follow !== null;
  for (const [index, { login, kind }] of source.owners.entries()) {
    const owner = options.details ? login : `owner ${index + 1}`;
    for (const [type, words, what] of [
      ['issue', 'is:issue', 'open issues'],
      ['pr', 'is:pull-request', 'open pull requests'],
    ] as const) {
      const found = await search.all(`${words} is:open ${kind}:${login}`);
      rows.push(
        row(
          `${owner}: ${what}`,
          found,
          (repo) => repo.follow === 'full' && repo.owner.toLowerCase() === login.toLowerCase(),
          (item) => item.type === type
        )
      );
    }
  }

  const asked = await search.all('is:pull-request is:open review-requested:@me');
  const byMe = await search.all('is:pull-request is:open user-review-requested:@me');
  const direct = new Set(byMe.map(({ ref }) => ref));
  rows.push(
    row('review asked of me', byMe, shown, (item) => item.review === 'me'),
    row(
      'review asked of my teams',
      asked.filter(({ ref }) => !direct.has(ref)),
      shown,
      (item) => item.review === 'team'
    )
  );

  const issues = await search.all('is:issue is:open involves:@me');
  const pulls = [
    ...(await search.all('is:pull-request is:open involves:@me')),
    ...(await search.all('is:pull-request is:open review-involves:@me')),
    ...asked,
  ];
  for (const [label, found, type] of [
    ['involves me: issues', issues, 'issue'],
    ['involves me: pull requests', unique(pulls), 'pr'],
  ] as const) {
    rows.push(row(label, found, shown, (item) => item.type === type && item.involved));
  }

  return report(source, rows, repos, search.count(), options);
}

function chooseSource({ sources }: Instance, name: string | undefined): Source {
  const github = sources.filter(({ kind }) => kind === 'github');
  const chosen = name === undefined ? github : github.filter((source) => source.name === name);
  const [first, ...others] = chosen;
  if (first && others.length === 0) return first;
  const names = github.map((source) => `"${source.name}"`).join(', ');
  if (name !== undefined && !first) {
    throw new VerifyError(
      `There is no GitHub source named "${name}". There is: ${names || 'none'}`
    );
  }
  if (!first) throw new VerifyError('This instance has no GitHub source');
  throw new VerifyError(`Say which source to check, by its name: ${names}`);
}

const nameOf = (owner: string, name: string) => `${owner}/${name}`.toLowerCase();

const unique = (found: Found[]) => [...new Map(found.map((one) => [one.ref, one])).values()];

function report(
  source: Source,
  rows: Row[],
  repos: Map<string, Repo>,
  searches: number,
  { details, colour }: CompareOptions
): { output: string; code: 0 | 1 } {
  const width = Math.max(...rows.map(({ label }) => label.length));
  const line = (label: string, cells: (string | number)[]) =>
    `${label.padEnd(width)}  ${cells.map((cell, i) => String(cell).padStart(COLUMNS[i]!.length)).join('  ')}`;
  const lines = [line('', COLUMNS)];
  const behind: string[] = [];
  let gaps = 0;

  for (const { label, here, there, notFollowed } of rows) {
    const hereRefs = new Set(here.map(({ ref }) => ref));
    const thereRefs = new Set(there.map(({ ref }) => ref));
    const onlyHere = here.filter(({ ref }) => !thereRefs.has(ref));
    const onlyThere = there.filter(({ ref }) => !hereRefs.has(ref));
    const text = line(label, [
      here.length,
      there.length,
      onlyHere.length,
      onlyThere.length,
      notFollowed,
    ]);
    if (onlyHere.length + onlyThere.length === 0) {
      lines.push(text);
      continue;
    }
    gaps++;
    const marked = `${text}  <- gap`;
    lines.push(colour ? `\x1b[31m${marked}\x1b[0m` : marked);
    const since = ({ updatedAt }: { updatedAt: number }) =>
      updatedAt > source.lastSuccessAt! ? ' (changed since the last collection)' : '';
    for (const item of onlyHere) {
      const { owner, name } = repos.get(item.repoId)!;
      behind.push(
        `  only on aufait: ${source.publicUrl}/${owner}/${name}/issues/${item.number}${since(item)}`
      );
    }
    for (const found of onlyThere) {
      behind.push(
        `  only on GitHub: ${source.publicUrl}/${found.owner}/${found.repo}/issues/${found.number}${since(found)}`
      );
    }
  }

  lines.push(
    '',
    `Last successful collection: ${new Date(source.lastSuccessAt!).toISOString()}. Searches made: ${searches}.`,
    gaps === 0 ? 'Every line agrees.' : `Lines that differ: ${gaps}.`
  );
  if (gaps > 0 && details) lines.push('', ...new Set(behind));
  if (gaps > 0 && !details) {
    lines.push(
      '--details lists the items behind the gaps, with the names of private repositories.'
    );
  }
  return { output: lines.join('\n'), code: gaps === 0 ? 0 : 1 };
}
