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

export type HttpResponse = { body: unknown; headers: Headers }; // the body is parsed JSON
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
  branch: { name: string; head: string; ci: CiState } | null; // null: an empty repository
  branchUnavailable?: true;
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
  branchCi(repo: ForgeRepo): Promise<{ state: CiState; at: number | null }>;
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
