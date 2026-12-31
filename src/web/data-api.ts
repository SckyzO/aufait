/** What the Data section of the settings reads and writes. */
import { type QueryClient, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  type ExportFile,
  exportText,
  type ImportAnswer,
  MAX_IMPORT_BYTES,
} from '../shared/export.ts';
import type { CycleRow } from '../shared/sources.ts';
import { ApiError, request } from './api.ts';

/**
 * Read often while it is looked at: a collection can end between a read of the sources and one of
 * the log, and nothing would then ask for its line for a minute.
 */
export const useCycles = (sourceId: string | undefined) =>
  useQuery({
    queryKey: ['cycles', sourceId],
    queryFn: () =>
      request<CycleRow[]>('GET', `/api/cycles?source=${encodeURIComponent(sourceId!)}`),
    enabled: sourceId !== undefined,
    refetchInterval: 5_000,
  });

function save(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  // Not at once: a browser can still be taking the file when the call that asked for it returns.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** The day of this browser: that of Greenwich names the eve for part of the night. */
function today(): string {
  const now = new Date();
  const two = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`;
}

/** Asked for as any other read, so that an ended session or a stopped server is said as such. */
export const useExport = () =>
  useMutation({
    mutationFn: () => request<ExportFile>('GET', '/api/data/export'),
    onSuccess: (file) => save(`aufait-${today()}.json`, exportText(file)),
  });

export type Chosen = { name: string; content: object };

/** What the file holds, or why it cannot even be sent. The server judges the rest. */
export async function readFile(file: File): Promise<Chosen | 'invalid' | 'large'> {
  if (file.size > MAX_IMPORT_BYTES) return 'large';
  let content: unknown;
  try {
    content = JSON.parse(await file.text());
  } catch {
    return 'invalid';
  }
  return typeof content === 'object' && content !== null ? { name: file.name, content } : 'invalid';
}

/** All that was read may have changed: nothing of it is kept, on screen or not. */
async function readAllAgain(client: QueryClient): Promise<void> {
  // A read that started before the write would bring back what it replaced.
  await client.cancelQueries();
  client.removeQueries({ type: 'inactive' });
  await client.invalidateQueries();
}

export function useImport() {
  const client = useQueryClient();
  return useMutation({
    gcTime: 0,
    mutationFn: ({ content }: Chosen) => request<ImportAnswer>('POST', '/api/data/import', content),
    onSettled: () => readAllAgain(client),
  });
}

export function useErase() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => request<void>('DELETE', '/api/data', {}),
    onSettled: () => readAllAgain(client),
  });
}

export const isInvalid = (error: Error): boolean =>
  error instanceof ApiError && error.code === 'invalid_input';
