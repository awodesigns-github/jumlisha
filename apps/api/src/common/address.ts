import { isIP } from 'node:net';
import type { Request } from 'express';

/**
 * The network address used for the limits on tries. An IPv6 address counts by its /64, since one
 * home or phone usually holds a whole /64. A forwarded address that is not an address is ignored
 * in favour of the socket's own.
 */
export function clientAddress(request: Request): string | null {
  for (const candidate of [request.ip, request.socket?.remoteAddress]) {
    const limited = candidate ? limitAddress(candidate) : null;
    if (limited) return limited;
  }
  return null;
}

export function limitAddress(raw: string): string | null {
  const address = raw.trim().replace(/%.*$/, '');
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(address);
  if (mapped && isIP(mapped[1]!) === 4) return mapped[1]!;
  const kind = isIP(address);
  if (kind === 4) return address;
  if (kind !== 6) return null;
  const groups = expandIpv6(address);
  return groups ? `${groups.slice(0, 4).join(':')}::/64` : null;
}

/** Eight groups of four hex digits, or null. */
function expandIpv6(address: string): string[] | null {
  let text = address.toLowerCase();
  // A tail written as IPv4 becomes two groups.
  const tail = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(text);
  if (tail) {
    const [a, b, c, d] = tail[1]!.split('.').map(Number) as [number, number, number, number];
    text = text.slice(0, -tail[1]!.length) + `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...rest];
  if (groups.length !== 8 || !groups.every((group) => /^[0-9a-f]{1,4}$/.test(group))) return null;
  return groups.map((group) => group.padStart(4, '0'));
}
