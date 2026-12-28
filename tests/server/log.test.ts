import { expect, test } from 'vitest';
import { createLogger, type Logger } from '../../src/server/log.ts';

function lines(level: Parameters<typeof createLogger>[0], run: (log: Logger) => void) {
  const written: string[] = [];
  run(createLogger(level, (line) => written.push(line)));
  return written;
}

test('one line of JSON for each event', () => {
  const [line = '', ...rest] = lines('info', (log) =>
    log.info('started', { port: 8080, demo: false, title: 'two\nlines' })
  );
  expect(rest).toEqual([]);
  expect(line).not.toContain('\n');
  const { time, ...entry } = JSON.parse(line);
  expect(new Date(time).toISOString()).toBe(time);
  expect(entry).toEqual({
    level: 'info',
    event: 'started',
    port: 8080,
    demo: false,
    title: 'two\nlines',
  });
});

test('nothing below the chosen level', () => {
  const all = (log: Logger) => {
    log.debug('a');
    log.info('b');
    log.warn('c');
    log.error('d');
  };
  const events = (level: Parameters<typeof lines>[0]) =>
    lines(level, all).map((line) => JSON.parse(line).event);
  expect(events('debug')).toEqual(['a', 'b', 'c', 'd']);
  expect(events('warn')).toEqual(['c', 'd']);
  expect(events('error')).toEqual(['d']);
});

test('an error gives its name, message and stack, and nothing it carries', () => {
  const error = Object.assign(new TypeError('no answer', { cause: { token: 'hidden' } }), {
    request: { password: 'hidden' },
  });
  const [line = ''] = lines('info', (log) => log.error('failed', { error, status: 500 }));
  expect(JSON.parse(line)).toMatchObject({ status: 500 });
  expect(JSON.parse(line).error).toEqual({
    name: 'TypeError',
    message: 'no answer',
    stack: error.stack,
  });
  expect(line).not.toContain('hidden');
});

test('a thrown value that is not an error says so, without its content', () => {
  const [line = ''] = lines('info', (log) =>
    log.error('failed', { error: { password: 'hidden' } })
  );
  expect(JSON.parse(line).error).toEqual({ message: 'not an Error: object' });
});

// Checked by the compiler: these lines only have to be refused.
test('an object cannot be logged whole', () => {
  const body = { password: 'hidden' };
  lines('error', (log) => {
    // @ts-expect-error an object is not a field
    log.info('received', { body });
    // @ts-expect-error neither is a list
    log.info('received', { ids: ['a'] });
  });
});
