// Addresses on domains reserved for documentation and testing (RFC 2606,
// RFC 6761): example.com, example.net, example.org and anything under the
// .example, .test, .invalid and .localhost top-level domains. Mail to them can
// never be delivered, so sending only produces bounces. Sample data, tests
// and the stress test all use them.
const RESERVED_DOMAINS = ['example.com', 'example.net', 'example.org'];
const RESERVED_TLDS = ['example', 'test', 'invalid', 'localhost'];

export function isReservedAddress(address: string | null | undefined): boolean {
  const at = (address ?? '').lastIndexOf('@');
  if (at < 0) return false;
  const domain = address!.slice(at + 1).trim().toLowerCase().replace(/\.$/, '');
  if (!domain) return false;
  if (RESERVED_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`))) return true;
  const tld = domain.slice(domain.lastIndexOf('.') + 1);
  return RESERVED_TLDS.includes(tld);
}
