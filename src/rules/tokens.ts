import type { Expiry } from '../shared/model.ts';
import type { OwnerKind } from '../shared/sources.ts';
import { DAY } from './reasons.ts';

/** Days of notice before a token expires: an organisation has to approve the next one. */
export const WARN_DAYS: Record<OwnerKind, number> = { user: 14, org: 30 };

export function expiryOf(expiresAt: number | null, warnDays: number, now: number): Expiry {
  if (expiresAt === null) return 'unknown';
  if (now >= expiresAt) return 'expired';
  return expiresAt - now <= warnDays * DAY ? 'soon' : 'ok';
}
