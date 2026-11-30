// A small in-memory limit on sign-in and OAuth requests per address, against
// guessing and floods (one API process per install, so memory is enough).
// Requests over the limit get 429 until the minute is up.

const WINDOW_MS = 60_000;
const hits = new Map<string, { start: number; count: number }>();

export const SIGN_IN_LIMIT = 30;

// Whether this request may go ahead; counts it either way.
export function allowRequest(bucket: string, ip: string, limit = SIGN_IN_LIMIT, now = Date.now()): boolean {
  const key = `${bucket}|${ip}`;
  const cur = hits.get(key);
  if (!cur || now - cur.start >= WINDOW_MS) {
    hits.set(key, { start: now, count: 1 });
    if (hits.size > 50_000) sweep(now);
    return true;
  }
  cur.count += 1;
  return cur.count <= limit;
}

function sweep(now: number): void {
  for (const [k, v] of hits) if (now - v.start >= WINDOW_MS) hits.delete(k);
}

// Which limit a path falls under, or null for none.
export function limitBucket(path: string): string | null {
  if (path.startsWith('/v1/auth/') && path !== '/v1/auth/config' && path !== '/v1/auth/logout') return 'sign_in';
  if (path === '/oauth/token' || path === '/oauth/authorize' || path === '/oauth/register') return 'oauth';
  return null;
}

// Logged at most once a minute per address, so a flood does not fill the log.
const logged = new Map<string, number>();
export function shouldLogFailure(ip: string, now = Date.now()): boolean {
  const last = logged.get(ip);
  if (last !== undefined && now - last < WINDOW_MS) return false;
  logged.set(ip, now);
  if (logged.size > 10_000) for (const [k, v] of logged) if (now - v >= WINDOW_MS) logged.delete(k);
  return true;
}
