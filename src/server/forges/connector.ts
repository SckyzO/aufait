/**
 * What a forge has to give. A connector translates: it holds no rule, never sees the database and
 * reaches the network only through `Http`.
 */
import type {
  Account,
  CiState,
  ForgeAct,
  Item,
  PullState,
  SourceStatus,
} from '../../shared/model.ts';
import type { OwnerKind, TokenRights } from '../../shared/sources.ts';

/** The body is parsed JSON, or undefined: nothing new since what `if-none-match` names. */
export type HttpResponse = { body: unknown; headers: Headers };
/** Reading only: there is no way to write to a forge. */
export type Http = {
  get(url: string, headers: Record<string, string>): Promise<HttpResponse>;
  query(
    url: string,
    document: string,
    variables: Record<string, unknown>,
    headers: Record<string, string>
  ): Promise<HttpResponse>;
};

export type Owner = { login: string; kind: OwnerKind };
export type Identity = { login: string; rights: TokenRights; expiresAt: number | null };
export type ForgeRepo = {
  forgeId: string;
  owner: Owner;
  name: string;
  archived: boolean;
  fork: boolean;
  createdAt: number;
  canAdmin: boolean;
  canMerge: boolean;
  /** Null: an empty repository. A head that is null is refused with its state: ask `branchCi`. */
  branch: { name: string; head: string | null; ci: CiState } | null;
  branchUnavailable?: true;
};
/** The head and the tags are only there for a branch whose own head is refused. */
export type BranchCi = {
  state: CiState;
  at: number | null;
  head?: string; // the commit it is about
  tags?: string[]; // of the answers it comes from, to know for free that they have not changed
};
export type PullCheck = { ref: string; head: string; ci: CiState; conflict: boolean | null }; // null: not computed yet
export type ForgeItem = {
  ref: string; // the forge's own id, to read it again
  repo: ForgeRepo;
  number: number;
  type: Item['type'];
  title: string;
  author: Account;
  state: Item['state'];
  draft: boolean;
  createdAt: number;
  updatedAt: number;
  closedAt: number | null;
  assignedAt: number | null;
  reviewRequest: Item['reviewRequest'];
  mentionedAt: number | null;
  acts: ForgeAct[]; // oldest first, the opening included
  pr:
    | (Omit<PullCheck, 'ref'> &
        Pick<PullState, 'changesRequestedAt' | 'approvedAt' | 'reviewRequired' | 'reviewPending'>)
    | null;
};
export type ItemRef = { ref: string; updatedAt: number };
export type Mine = { items: ItemRef[]; teamReviews: Set<string>; directReviews: Set<string> };

/** Each call reads every page, or throws a ForgeError. */
export interface Connection {
  identify(): Promise<Identity>;
  repos(): Promise<ForgeRepo[]>;
  confirmAccess(repo: ForgeRepo): Promise<void>; // a private repository can look deleted
  mine(since: number): Promise<Mine>; // all that involves me and is open, or was updated since
  changed(owner: Owner, since: number): Promise<ItemRef[]>;
  items(refs: string[]): Promise<Map<string, ForgeItem | null>>; // null: gone; absent: refused to the token
  everything(repo: ForgeRepo, closedSince: number): Promise<ForgeItem[]>;
  checks(refs: string[]): Promise<PullCheck[]>;
  /** `before`: what it gave the last time, or null to read all of it again. */
  branchCi(repo: ForgeRepo, before: BranchCi | null): Promise<BranchCi>;
}

export type Connector = {
  kind: string;
  defaultUrl: string;
  connect(access: { baseUrl: string; token: string }, http: Http): Connection;
  /** The page of the forge that creates a token, filled in. Null if it has none. */
  newTokenUrl(baseUrl: string, name: string, owner: Owner | null): string | null;
};

export type Problem = NonNullable<SourceStatus['problem']>;

export class ForgeError extends Error {
  readonly problem: Problem;
  readonly resumeAt: number | null; // not to ask again before, when the forge says

  constructor(problem: Problem, resumeAt: number | null, message: string) {
    super(message);
    this.name = 'ForgeError';
    this.problem = problem;
    this.resumeAt = resumeAt;
  }
}
