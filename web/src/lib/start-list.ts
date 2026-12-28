// What a page needs as the app starts: which page an address opens, and its
// first reads. Used by the app (lib/start.ts, lib/pages.tsx) and by the small
// script inside index.html that asks before the app's code has arrived
// (lib/start-inline.ts, put there by vite.start.ts), so the two cannot differ.
// No imports here: that script stays small, and the API's tests check this file too.

export type PageName = 'Home' | 'ObjectTable' | 'ListPage' | 'RecordPage' | 'CustomView' | 'CardScanner' | 'Settings';

const partsOf = (pathname: string, base: string) => pathname.replace(base, '').split('/').filter(Boolean);

// the page an address opens (a file in src/pages)
export function pageName(pathname: string, base: string): PageName | null {
  const [first, second, third] = partsOf(pathname, base);
  if (!first) return 'Home';
  if (first === 'objects' && second) return !third ? 'ObjectTable' : second === 'lists' ? 'ListPage' : 'RecordPage';
  if (first === 'view') return 'CustomView';
  if (first === 'scan') return 'CardScanner';
  if (first === 'settings') return 'Settings';
  return null;
}

// Only in a browser where someone was signed in last time: a visitor who is not
// gets the sign-in page after one refused request, not eight.
export const SIGNED_IN_KEY = 'pcrm.signedIn';
export function wasSignedIn(): boolean {
  try {
    return localStorage.getItem(SIGNED_IN_KEY) === '1';
  } catch {
    return false;
  }
}

export const mePath = () => `/v1/me?time_zone=${encodeURIComponent(Intl.DateTimeFormat().resolvedOptions().timeZone ?? '')}`;
export const UNREAD_MENTIONS = '/v1/me/mentions?unread=1&limit=100';
export const GET_STARTED = '/v1/me/get-started';

// the first page of a record's activities, as its Activity tab asks for it (pages/RecordPage.tsx)
export const ACTIVITY_PAGE = 25;
// objects whose page has no such tab, and the ones that write as they open (check-payments), which drops early answers
const NO_ACTIVITIES = ['users', 'booking_pages', 'form_submissions', 'email_campaigns', 'quotes', 'invoices'];
export function firstActivities(object: string, id: string, search: string): string | null {
  // ?tab=, ?s= or an opened activity may ask for others
  return search || NO_ACTIVITIES.includes(object) ? null : `/v1/objects/${object}/${encodeURIComponent(id)}/activities?limit=${ACTIVITY_PAGE}`;
}

interface Address { pathname: string; search: string; hash: string }

// what the page at this address reads first, for the ones that need nothing else to know it
export function pageRequests({ pathname, search, hash }: Address, base: string): string[] {
  const [page, object, id] = partsOf(pathname, base);
  if (!page) return [UNREAD_MENTIONS, GET_STARTED];
  if (page === 'objects' && object && /^[a-z][a-z0-9_]*$/.test(object)) {
    if (!id) return [`/v1/schema/${object}`, `/v1/ui/views?object=${object}`, `/v1/association-labels?object=${object}`];
    if (!/^[0-9a-f]{10}$/.test(id)) return [];
    const record = [`/v1/schema/${object}`, `/v1/objects/${object}/${id}`];
    if (object === 'lists' || object === 'users') return record;
    const activities = firstActivities(object, id, search);
    return [...record, `/v1/objects/${object}/${id}/associated`, ...(activities ? [activities] : [])];
  }
  if (page === 'view' && new URLSearchParams(search).get('draft') !== '1') {
    try {
      const slug = decodeURIComponent(hash.slice(1).split('?')[0]!).trim().toLowerCase();
      return slug ? [`/v1/views/${encodeURIComponent(slug)}`] : [];
    } catch {
      return [];
    }
  }
  return [];
}

// everything asked for as the app starts at this address
export const startPaths = (address: Address, base: string, signedIn: boolean): string[] =>
  [mePath(), ...(signedIn ? ['/v1/schema', '/v1/ui/nav', '/v1/views', '/v1/ui/settings', ...pageRequests(address, base)] : [])];

declare global {
  interface Window {
    // the answers index.html's script asked for, by path, until the app takes them (lib/start.ts)
    __pcrmEarly?: Record<string, Promise<Response | null>>;
  }
}
