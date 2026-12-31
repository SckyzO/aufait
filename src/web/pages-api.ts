/** What the pages other than the overview and the inbox read. */
import { queryOptions, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import {
  type BotsResponse,
  type ReposResponse,
  SEARCH_MAX,
  type SearchResults,
  type StockResponse,
  type ViewContext,
} from '../shared/api.ts';
import { FIGURES, request, useFigures } from './api.ts';
import { type Filter, filterQuery } from './filter.ts';

const usePage = <T extends { context: ViewContext }>(name: string, filter: Filter) =>
  useFigures<T>(`/api/pages/${name}?${filterQuery(filter)}`, ({ context }) => context.sources, {
    keep: true,
  });

export const useReposPage = (filter: Filter) => usePage<ReposResponse>('repos', filter);
export const useStockPage = (filter: Filter) => usePage<StockResponse>('stock', filter);
export const useBotsPage = (filter: Filter) => usePage<BotsResponse>('bots', filter);

const SHORTEST = 2; // as the server, which finds nothing under it
const DELAY = 150; // milliseconds without a key before a question is asked

/** What to ask for what is in the field: nothing while it is too short. */
export function wantedText(text: string): string {
  const wanted = text.trim().slice(0, SEARCH_MAX);
  return wanted.length < SHORTEST ? '' : wanted;
}

/** Asks after the delay, unless cancelled by the next key. An emptied field does not wait. */
export function later(wanted: string, ask: (wanted: string) => void): () => void {
  const timer = setTimeout(ask, wanted === '' ? 0 : DELAY, wanted);
  return () => clearTimeout(timer);
}

export function searchOptions(wanted: string, filter: Filter) {
  const path = `/api/search?${filterQuery(filter)}&${new URLSearchParams({ q: wanted })}`;
  return queryOptions<SearchResults | null>({
    // Among the figures, so that a ticket hidden from the results leaves them.
    queryKey: [...FIGURES, path, filter.space],
    queryFn: () => request<SearchResults>('GET', path),
    enabled: wanted !== '',
    // An answer of its own, that of no question: what was found before an emptied field would
    // otherwise come back while the next question is on its way.
    initialData: wanted === '' ? null : undefined,
    // While I type only: what another space holds is not an answer in this one.
    placeholderData: (data, query) => (query?.queryKey.at(-1) === filter.space ? data : undefined),
    gcTime: 0,
  });
}

/** The results for the text of a field, as it is typed. Those of the last question meanwhile. */
export function useSearchResults(text: string, filter: Filter) {
  const wanted = wantedText(text);
  const [asked, setAsked] = useState('');
  useEffect(() => later(wanted, setAsked), [wanted]);
  const query = useQuery(searchOptions(asked, filter));
  return {
    ...query,
    data: (wanted !== '' && query.data) || undefined,
    // During the delay, what there is answers the question asked before.
    isPlaceholderData: query.isPlaceholderData || asked !== wanted,
  };
}
