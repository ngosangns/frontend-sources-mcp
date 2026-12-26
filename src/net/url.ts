import { BlockList, isIP } from 'node:net';

const PRIVATE = new BlockList();
for (const [ip, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3]] as const) {
  PRIVATE.addSubnet(ip, bits, 'ipv4');
}
for (const [ip, bits] of [['::', 128], ['::1', 128], ['0:0:0:0:ffff:0:0:0', 96], ['64:ff9b::', 96], ['100::', 64], ['2001::', 32], ['2001:db8::', 32], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) {
  PRIVATE.addSubnet(ip, bits, 'ipv6');
}

export function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  if (!family) return true;
  // BlockList also matches IPv4-mapped IPv6 addresses against the IPv4 rules.
  return PRIVATE.check(address, family === 4 ? 'ipv4' : 'ipv6');
}

/** Parses an http(s) URL that does not point at this machine or a private network; throws otherwise. */
export function publicUrl(value: string, base?: string): URL {
  const url = new URL(value, base);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(`unsupported protocol ${url.protocol}`);
  if (url.username || url.password) throw new Error('credentials in URL');
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (isIP(host) ? isPrivateAddress(host) : !host.includes('.') || /(^|\.)(localhost|local|internal|lan|home\.arpa)$/i.test(host)) throw new Error(`private address ${host}`);
  return url;
}

/** For links stored in the catalog: the URL if it is a public http(s) URL, else undefined. */
export function safeLink(value: unknown, base?: string): string | undefined {
  if (typeof value !== 'string' || !value.trim() || value.length > 2000) return undefined;
  try {
    return publicUrl(value.trim(), base).href;
  } catch {
    return undefined;
  }
}
