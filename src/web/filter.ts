import { settingsSchema, type Settings } from '../shared/settings.ts';

export type Weeks = Settings['general']['weeks'];
export type Filter = { space: string | null; weeks: Weeks }; // null for every space

export const WEEKS: readonly Weeks[] = [...settingsSchema.shape.general.shape.weeks.values];

/** The filter lives in the address of the page, so that a reload or a bookmark keeps it. */
export function readFilter(search: string, defaultWeeks: Weeks): Filter {
  const params = new URLSearchParams(search);
  return {
    space: params.get('space') || null,
    weeks: WEEKS.find((weeks) => String(weeks) === params.get('weeks')) ?? defaultWeeks,
  };
}

/** The same words in the address of the page and in the requests. */
export const filterQuery = ({ space, weeks }: Filter): string =>
  new URLSearchParams({ ...(space !== null && { space }), weeks: String(weeks) }).toString();
