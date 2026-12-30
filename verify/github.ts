/**
 * The searches of GitHub that the figures of an instance are checked against. Written apart from
 * the connector on purpose: a mistake of the connector must not be repeated here.
 */

/** Its message is shown as it is: it never quotes the token. */
export class VerifyError extends Error {
  override name = 'VerifyError';
}

export type Found = {
  ref: string;
  owner: string;
  repo: string;
  number: number;
  updatedAt: number;
};

export type SearchOptions = {
  baseUrl: string; // of the forge, as the source has it
  token: string;
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  /** Said while waiting. */
  note: (message: string) => void;
};

const PER_PAGE = 100;
const MOST_FOUND = 1000; // GitHub gives no more
const MOST_WAITS = 10;

export function apiUrl(baseUrl: string): string {
  return baseUrl === 'https://github.com' ? 'https://api.github.com' : `${baseUrl}/api/v3`;
}

export function createSearch({ baseUrl, token, fetch, sleep, note }: SearchOptions) {
  let count = 0;
  let resumeAfter = 0; // ms to wait before the next search: the allowance is shared with the instance

  async function wait(ms: number): Promise<void> {
    note(`Waiting ${Math.ceil(ms / 1000)} s for the search allowance of GitHub.`);
    await sleep(ms);
  }

  async function page(query: string, number: number) {
    const url = `${apiUrl(baseUrl)}/search/issues?${new URLSearchParams({
      q: query,
      sort: 'created',
      order: 'asc',
      per_page: String(PER_PAGE),
      page: String(number),
    })}`;
    for (let waited = 0; ; waited++) {
      if (resumeAfter > 0) await wait(resumeAfter);
      resumeAfter = 0;
      const response = await fetch(url, {
        // A redirection would take the token somewhere else.
        redirect: 'error',
        headers: {
          authorization: `Bearer ${token}`,
          accept: 'application/vnd.github+json',
          'user-agent': 'aufait-verify',
          'x-github-api-version': '2022-11-28',
          // The identifiers the instance stores.
          'x-github-next-global-id': '1',
        },
      }).catch(() => {
        throw new VerifyError(`Cannot reach ${new URL(url).host}`);
      });
      count++;
      const pause = pauseOf(response.headers);
      if (response.ok) {
        resumeAfter = response.headers.get('x-ratelimit-remaining') === '0' ? pause : 0;
        return (await response.json()) as SearchAnswer;
      }
      const body = await response.text();
      const limited =
        response.status === 429 ||
        (response.status === 403 &&
          (response.headers.has('retry-after') ||
            response.headers.get('x-ratelimit-remaining') === '0' ||
            /rate limit/i.test(body)));
      if (!limited || waited >= MOST_WAITS) {
        throw new VerifyError(`GitHub answered ${response.status} to a search`);
      }
      await wait(pause);
    }
  }

  return {
    count: () => count,
    async all(query: string): Promise<Found[]> {
      const found = new Map<string, Found>();
      for (let number = 1; ; number++) {
        const answer = await page(query, number);
        if (answer.incomplete_results) {
          throw new VerifyError('GitHub could not finish a search: run verify again');
        }
        if (answer.total_count > MOST_FOUND) {
          throw new VerifyError(
            `A search finds more than ${MOST_FOUND} items: cannot compare them`
          );
        }
        for (const item of answer.items) {
          const [, owner, repo] = /\/repos\/([^/]+)\/([^/]+)$/.exec(item.repository_url) ?? [];
          if (!owner || !repo) throw new VerifyError('GitHub did not say where an item is');
          found.set(item.node_id, {
            ref: item.node_id,
            owner,
            repo,
            number: item.number,
            updatedAt: Date.parse(item.updated_at),
          });
        }
        if (answer.items.length < PER_PAGE) return [...found.values()];
        if (number * PER_PAGE >= answer.total_count) return [...found.values()];
      }
    },
  };
}

type SearchAnswer = {
  total_count: number;
  incomplete_results: boolean;
  items: { node_id: string; number: number; updated_at: string; repository_url: string }[];
};

/** How long GitHub asks to wait, by its own clock. A minute when it does not say. */
function pauseOf(headers: Headers): number {
  const after = Number(headers.get('retry-after') ?? NaN);
  if (Number.isFinite(after)) return (after + 1) * 1000;
  const reset = Number(headers.get('x-ratelimit-reset') ?? NaN) * 1000;
  const now = Date.parse(headers.get('date') ?? '');
  const left = reset - now;
  return Number.isFinite(left) ? Math.max(0, left) + 1000 : 60_000;
}
