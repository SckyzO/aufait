import { BlockList, isIPv6 } from 'node:net';
import type { Env } from '../env.ts';

/** Tells whether a request comes from the proxy, with a user signed in there. */
export function createProxyCheck({ header, from }: NonNullable<Env['proxy']>) {
  const trusted = new BlockList();
  for (const entry of from) {
    const [address = '', prefix] = entry.split('/');
    const type = isIPv6(address) ? 'ipv6' : 'ipv4';
    if (prefix === undefined) trusted.addAddress(address, type);
    else trusted.addSubnet(address, Number(prefix), type);
  }
  const name = header.toLowerCase();

  // `headers` keeps repeated ones apart: joined, they look like a single value.
  return (address: string, headers: NodeJS.Dict<string[]>): boolean => {
    const values = headers[name];
    return (
      // An address written ::ffff:10.0.0.2 matches the rules for 10.0.0.2.
      trusted.check(address, isIPv6(address) ? 'ipv6' : 'ipv4') &&
      values?.length === 1 &&
      values[0]?.trim() !== ''
    );
  };
}
