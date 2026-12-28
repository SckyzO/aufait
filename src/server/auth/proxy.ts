import { BlockList, isIP, isIPv6, SocketAddress } from 'node:net';
import type { Env } from '../env.ts';

const familyOf = (address: string) => (isIPv6(address) ? 'ipv6' : 'ipv4');

/** Tells whether an address is among these, each an address or a CIDR range. */
function createMatcher(entries: string[]): (address: string) => boolean {
  const list = new BlockList();
  for (const entry of entries) {
    const [address = '', prefix] = entry.split('/');
    if (prefix === undefined) list.addAddress(address, familyOf(address));
    else list.addSubnet(address, Number(prefix), familyOf(address));
  }
  // An address written ::ffff:10.0.0.2 matches the rules for 10.0.0.2.
  return (address) => list.check(address, familyOf(address));
}

/** Tells whether a request comes from the proxy, with a user signed in there. */
export function createProxyCheck({ header, from }: NonNullable<Env['proxy']>) {
  const isProxy = createMatcher(from);
  const name = header.toLowerCase();

  // `headers` keeps repeated ones apart: joined, they look like a single value.
  return (address: string, headers: NodeJS.Dict<string[]>): boolean => {
    const values = headers[name];
    return isProxy(address) && values?.length === 1 && values[0]?.trim() !== '';
  };
}

/** Gives the address of the client, from that of the connection and X-Forwarded-For. */
export function createClientAddress(proxies: string[]) {
  const isProxy = createMatcher(proxies);
  return (connection: string, forwardedFor = ''): string => {
    if (!isProxy(connection)) return connection;
    // Each proxy adds on the right the address that called it. The first one that
    // is not a proxy is the client: what stands before it is only what it claims.
    for (const entry of forwardedFor.split(',').reverse()) {
      const address = entry.trim();
      if (!isIP(address)) break;
      if (!isProxy(address)) {
        // Written in a single way: the limit and the log compare it as text.
        return new SocketAddress({ address, family: familyOf(address) }).address;
      }
    }
    return connection;
  };
}
