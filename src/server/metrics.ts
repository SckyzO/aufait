/**
 * What Prometheus reads, on a port of its own. It asks for no sign-in: hence no name of a repository
 * nor of an owner.
 */
import { Hono } from 'hono';
import type { Snapshot, SourceStatus } from '../shared/model.ts';
import type { Logger } from './log.ts';

type Gauge = [name: string, help: string, value: (source: SourceStatus) => number | null];

const seconds = (time: number | null): number | null => (time === null ? null : time / 1000);

const GAUGES: Gauge[] = [
  [
    'aufait_source_last_success_timestamp_seconds',
    'When the source was last read with success.',
    (source) => seconds(source.lastSuccessAt),
  ],
  [
    'aufait_source_unreadable_repos',
    'Followed repositories that the source cannot read.',
    (source) => source.unreadableRepos,
  ],
  [
    'aufait_source_token_expiry_timestamp_seconds',
    'When the token of the source stops working.',
    (source) => seconds(source.token.expiresAt),
  ],
];

// The three characters that the text format reads as its own in the value of a label.
const escaped = (value: string): string =>
  value.replace(/[\\"\n]/g, (found) => (found === '\n' ? '\\n' : `\\${found}`));

export function metricsText(sources: SourceStatus[]): string {
  // A paused source is not read: its figures would only get older, and raise alerts.
  const active = sources.filter(({ paused }) => !paused);
  const lines = GAUGES.flatMap(([name, help, value]) => [
    `# HELP ${name} ${help}`,
    `# TYPE ${name} gauge`,
    ...active.flatMap((source) => {
      const found = value(source);
      // With the identifier: two sources can have the same name, and two series cannot.
      const labels = `id="${escaped(source.id)}",source="${escaped(source.name)}"`;
      return found === null ? [] : [`${name}{${labels}} ${found}`];
    }),
  ]);
  return `${lines.join('\n')}\n`;
}

export function metricsApp(snapshot: () => Snapshot, log: Logger): Hono {
  return new Hono()
    .get('/metrics', (c) =>
      c.body(metricsText(snapshot().sources), 200, {
        'Content-Type': 'text/plain; version=0.0.4; charset=utf-8',
      })
    )
    .onError((error, c) => {
      log.error('request_failed', { error });
      return c.body(null, 500);
    });
}
