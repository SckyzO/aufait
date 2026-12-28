import type { Env } from './env.ts';

const LEVELS = ['debug', 'info', 'warn', 'error'] as const satisfies Env['logLevel'][];

// The log cannot tell what is secret. Taking single values only means that each
// one is named by whoever logs it: a request body or the settings do not fit.
type Fields<K extends string> = {
  [P in K]: P extends 'error' ? unknown : string | number | boolean | null;
};
type Log = <K extends string>(event: string, fields?: Fields<K>) => void;

export type Logger = Record<Env['logLevel'], Log>;

/** Writes one line of JSON for each event. */
export function createLogger(
  level: Env['logLevel'],
  write: (line: string) => void = (line) => process.stdout.write(`${line}\n`)
): Logger {
  const at =
    (own: Env['logLevel']): Log =>
    (event, fields) => {
      if (LEVELS.indexOf(own) < LEVELS.indexOf(level)) return;
      const entry: Record<string, unknown> = {
        time: new Date().toISOString(),
        level: own,
        event,
        ...fields,
      };
      if ('error' in entry) entry.error = describeError(entry.error);
      write(JSON.stringify(entry));
    };
  return { debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error') };
}

// Errors also carry whatever their library attached: a request, its headers…
function describeError(error: unknown) {
  if (!Error.isError(error)) return { message: `not an Error: ${typeof error}` };
  return { name: error.name, message: error.message, stack: error.stack };
}
