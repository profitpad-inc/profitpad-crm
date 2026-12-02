import { lookup, type LookupAddress } from 'node:dns';
import { isIP } from 'node:net';
import { badRequest } from './errors.js';
import { isBlockedAddress } from './oauth.js';

// Address rules for places the CRM sends data to on an admin's say-so
// (webhooks) or fetches from (document template images): https on a public
// address, checked again when connecting.

export function checkUrl(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) throw badRequest('url is required');
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw badRequest('url is not a valid address');
  }
  if (url.username || url.password) throw badRequest('url cannot hold a user name or password; use the secret header');
  const host = url.hostname.toLowerCase();
  // https on a public address only: these reach services over the internet,
  // never over the server's own network
  if (url.protocol !== 'https:') throw badRequest('url must use https');
  const bare = host.replace(/^\[|\]$/g, '');
  const family = isIP(bare);
  if (family && isBlockedAddress(bare, family)) throw badRequest('url points at a private address');
  if (url.href.length > 2000) throw badRequest('url is too long');
  return url.href;
}

// dns.lookup that refuses private addresses; used for the connection itself,
// so a second DNS answer cannot swap one in.
export function guardedLookup(hostname: string, options: { all?: boolean }, callback: (...args: any[]) => void) {
  lookup(hostname, { all: true }, (err, addresses: LookupAddress[]) => {
    if (err) return callback(err);
    if (addresses.length === 0 || addresses.some((a) => isBlockedAddress(a.address, a.family))) {
      return callback(new Error(`${hostname} resolves to an address that is not allowed`));
    }
    if (options?.all) return callback(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });
}
