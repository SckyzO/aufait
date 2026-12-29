import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';

const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const;
const SECRET_LENGTH = 32;
const DEMOS = { off: 'off', '1': 'normal', empty: 'empty', late: 'late' } as const;

export type Env = {
  port: number;
  dataDir: string;
  logLevel: (typeof LOG_LEVELS)[number];
  demo: (typeof DEMOS)[keyof typeof DEMOS];
  proxy: { header: string; from: string[] } | null;
  /** The reverse proxies in front, believed when they say who the client is. */
  trustedProxies: string[];
  /** Encrypts the tokens. Null: a key kept beside the data does. */
  appSecret: string | null;
  /** Null: no metrics. */
  metricsPort: number | null;
};

/** Its message is written for the administrator, and shown to them as it is. */
export class EnvError extends Error {
  override name = 'EnvError';
}

export function readEnv(vars: Record<string, string | undefined>): Env {
  // `||` and not `??`: a compose file sets a variable it has no value for to ''.
  const demo = readDemo(vars.DEMO || 'off');
  if (demo !== 'off' && (vars.AUTH_PROXY_HEADER || vars.AUTH_PROXY_FROM)) {
    // Rather than ignoring what was meant to guard the door.
    throw new EnvError(
      'DEMO runs without any sign-in, so it does not go with a proxy. Remove DEMO to run the real dashboard, or remove AUTH_PROXY_HEADER and AUTH_PROXY_FROM to run the demonstration'
    );
  }
  const port = readPort('PORT', vars.PORT || '8080');
  const metricsPort = vars.METRICS_PORT ? readPort('METRICS_PORT', vars.METRICS_PORT) : null;
  if (metricsPort === port) {
    throw new EnvError('METRICS_PORT must differ from PORT: the metrics ask for no sign-in');
  }
  return {
    port,
    dataDir: vars.DATA_DIR || '/data',
    logLevel: readLogLevel(vars.LOG_LEVEL || 'info'),
    demo,
    proxy: readProxy(vars.AUTH_PROXY_HEADER || '', vars.AUTH_PROXY_FROM || ''),
    trustedProxies: readAddresses('TRUSTED_PROXIES', vars.TRUSTED_PROXIES || ''),
    appSecret: readSecret(vars.APP_SECRET || '', vars.APP_SECRET_FILE || ''),
    metricsPort,
  };
}

function readPort(name: string, value: string): number {
  const port = Number(value);
  if (!/^\d+$/.test(value) || port < 1 || port > 65535) {
    throw new EnvError(`${name} must be a number from 1 to 65535, not "${value}"`);
  }
  return port;
}

function readLogLevel(value: string): Env['logLevel'] {
  const level = LOG_LEVELS.find((known) => known === value);
  if (!level) throw new EnvError(`LOG_LEVEL must be ${LOG_LEVELS.join(', ')}, not "${value}"`);
  return level;
}

function readDemo(value: string): Env['demo'] {
  if (!Object.hasOwn(DEMOS, value)) {
    throw new EnvError(`DEMO must be 1, empty, late or off, not "${value}"`);
  }
  return DEMOS[value as keyof typeof DEMOS];
}

function readProxy(header: string, value: string): Env['proxy'] {
  if (header) {
    const from = readAddresses('AUTH_PROXY_FROM', value);
    if (from.length === 0) {
      // Without a list, anyone could send the header and be signed in.
      throw new EnvError(
        'AUTH_PROXY_HEADER needs AUTH_PROXY_FROM, the addresses of the proxy (10.0.0.2 or 10.0.0.0/24, separated by commas)'
      );
    }
    return { header, from };
  }
  if (value) {
    throw new EnvError(
      'AUTH_PROXY_FROM needs AUTH_PROXY_HEADER, the header in which the proxy names the user (Remote-User, for example)'
    );
  }
  return null;
}

// No message here repeats a value: this one is secret, and so may be the path of
// the file, if someone gave the secret in its place.
function readSecret(value: string, path: string): string | null {
  if (value && path) {
    throw new EnvError('Set APP_SECRET or APP_SECRET_FILE, not both');
  }
  if (!value && !path) return null;
  const secret = value || readSecretFile(path);
  if (secret.length < SECRET_LENGTH) {
    throw new EnvError(
      `${value ? 'APP_SECRET' : 'The file of APP_SECRET_FILE'} must hold at least ${SECRET_LENGTH} random characters. To create them: openssl rand -base64 32`
    );
  }
  return secret;
}

function readSecretFile(path: string): string {
  try {
    // Most editors and commands end a file with a line break.
    return readFileSync(path, 'utf8').replace(/\r?\n$/, '');
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : 'unknown error';
    throw new EnvError(`Cannot read the file of APP_SECRET_FILE (${code})`);
  }
}

function readAddresses(name: string, value: string): string[] {
  const entries = value
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  for (const entry of entries) {
    if (!isAddressOrRange(entry)) {
      throw new EnvError(`${name}: "${entry}" is not an IP address or a CIDR range`);
    }
  }
  return entries;
}

function isAddressOrRange(entry: string): boolean {
  const [address = '', prefix, ...rest] = entry.split('/');
  const version = isIP(address);
  if (!version || rest.length > 0) return false;
  return (
    prefix === undefined || (/^\d+$/.test(prefix) && Number(prefix) <= (version === 4 ? 32 : 128))
  );
}
