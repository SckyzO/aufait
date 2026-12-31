import { describe, expect, test } from 'vitest';
import { IDLE, type RepoRow, type SubsetKey } from '../../src/shared/api.ts';
import { createI18n, LANGUAGES, type Lang } from '../../src/web/i18n/index.ts';
import { titleOf } from '../../src/web/parts/subset-drawer.tsx';
import { NOW } from '../rules/build.ts';

const KEYS: SubsetKey[] = [
  ...(['todo', 'waiting', 'nudge', 'new', 'snoozed', 'hidden'] as const),
  ...(['ci_failed', 'bots', 'tickets', 'asleep'] as const),
  ...(['bots_ready', 'bots_failed', 'bots_waiting'] as const),
  ...IDLE.map((bucket) => `idle:${bucket}` as const),
  ...IDLE.map((bucket) => `cell:${bucket}:forge.example/1` as const),
  'repo:forge.example/1',
  'opened:0',
  'closed:3',
];
const repo = { id: 'forge.example/1', name: 'widget' } as RepoRow;

describe.each(Object.keys(LANGUAGES) as Lang[])('the title of the drawer, in %s', (lang) => {
  const i18n = createI18n(lang);

  test.each(KEYS)('%s is never empty, known repository or not', (key) => {
    for (const known of [repo, undefined]) {
      const title = titleOf(key, known, NOW, i18n);
      expect(title.trim()).not.toBe('');
      expect(title).not.toContain('{');
    }
  });

  test('names the repository, and the age of a cell', () => {
    expect(titleOf('repo:forge.example/1', repo, NOW, i18n)).toBe('widget');
    const cell = titleOf('cell:m1_3:forge.example/1', repo, NOW, i18n);
    expect(cell).toContain('widget');
    expect(cell).toContain(i18n.t('idle.m1_3'));
  });
});
