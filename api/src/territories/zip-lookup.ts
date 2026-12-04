// The one-time lookup of every US zip with Google.
//
// Once this CRM has a Google Maps server key (Settings > Google Maps), a
// background job asks Geocoding about each zip in the list that ships with the
// app (assets/us-zips.csv: zip and state only) and fills auth.zip_reference
// with what Google answers: outline place id, point, city, county, state. Then
// the map can colour and name zips, and the lasso can catch them, without
// anyone clicking or uploading first.
//
// It uses this CRM's own key, and the answers stay in this CRM's database:
// nothing Google answers ships with the app or is shared between installs.
//
// One API process at a time (an advisory lock), about ten zips a second, in
// the list's order. Where it is lives in auth.zip_lookup, so a restart carries
// on after the last zip handled. A Google error stops it for ten minutes, then
// it tries the same zip again; saving a key tries again at once. Zips the CRM
// already knows everything about are skipped. Once the list is done it does
// not run again.

import { readFileSync } from 'node:fs';
import { pool } from '../db.js';
import { geocodeZip, loadSettings, type ZipPlace } from '../address.js';

const LOCK = 'territories.zip_lookup';
const BATCH = 5;
const PAUSE_MS = 500;
// how long one run of the job holds the lock
const RUN_MS = 25_000;
const RETRY_MS = 10 * 60_000;

export interface ZipLookupStatus {
  state: 'no_key' | 'waiting' | 'running' | 'done';
  total: number; done: number; found: number; not_found: number; skipped: number;
  last_error: string | null; last_error_at: string | null;
  started_at: string | null; finished_at: string | null;
}

let list: { zip: string; state: string }[] | null = null;
// The zips to ask about, in order. Read once.
export function zipList(): { zip: string; state: string }[] {
  if (list) return list;
  const text = readFileSync(new URL('../assets/us-zips.csv', import.meta.url), 'utf8');
  list = parseZipList(text);
  return list;
}

export function parseZipList(text: string): { zip: string; state: string }[] {
  const seen = new Set<string>();
  const out: { zip: string; state: string }[] = [];
  for (const line of text.split(/\r?\n/).slice(1)) {
    const [rawZip, rawState] = line.split(',');
    const zip = (rawZip ?? '').trim();
    if (!/^[0-9]{5}$/.test(zip) || seen.has(zip)) continue;
    seen.add(zip);
    const state = (rawState ?? '').trim().toUpperCase();
    out.push({ zip, state: /^[A-Z]{2}$/.test(state) ? state : '' });
  }
  return out.sort((a, b) => (a.zip < b.zip ? -1 : a.zip > b.zip ? 1 : 0));
}

// The first zip after `cursor` in the list (binary search; the list is sorted).
export function nextIndex(zips: { zip: string }[], cursor: string | null): number {
  if (!cursor) return 0;
  let lo = 0, hi = zips.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (zips[mid].zip <= cursor) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export async function zipLookupStatus(): Promise<ZipLookupStatus> {
  const s = await loadSettings();
  const { rows } = await pool.query(
    `select state, total, done, found, not_found, skipped, last_error, last_error_at, started_at, finished_at from auth.zip_lookup`);
  const r = rows[0];
  if (!r) {
    return { state: s.key ? 'waiting' : 'no_key', total: zipList().length, done: 0, found: 0, not_found: 0, skipped: 0, last_error: null, last_error_at: null, started_at: null, finished_at: null };
  }
  return {
    state: r.state === 'done' ? 'done' : s.key ? 'running' : 'no_key',
    total: r.total, done: r.done, found: r.found, not_found: r.not_found, skipped: r.skipped,
    last_error: r.last_error, last_error_at: r.last_error_at?.toISOString?.() ?? null,
    started_at: r.started_at?.toISOString?.() ?? null, finished_at: r.finished_at?.toISOString?.() ?? null
  };
}

// Writes what Google said about one zip, filling only what is not known yet.
async function remember(zip: string, listState: string, place: ZipPlace | null) {
  if (!place) {
    // Google does not know it: keep the zip and its state, marked as asked
    await pool.query(
      `insert into auth.zip_reference (zip, state, source) values ($1, nullif($2, ''), 'geocoding')
       on conflict (zip) do update set state = coalesce(auth.zip_reference.state, excluded.state), updated_at = now()
       where auth.zip_reference.state is null and excluded.state is not null`,
      [zip, listState]);
    return;
  }
  await pool.query(
    `insert into auth.zip_reference (zip, place_id, lat, lng, city, county, state, country, source)
     values ($1, $2, $3, $4, $5, $6, coalesce($7, nullif($8, '')), coalesce($9, 'US'), 'geocoding')
     on conflict (zip) do update set place_id = coalesce(auth.zip_reference.place_id, excluded.place_id),
       lat = coalesce(auth.zip_reference.lat, excluded.lat), lng = coalesce(auth.zip_reference.lng, excluded.lng),
       city = coalesce(auth.zip_reference.city, excluded.city), county = coalesce(auth.zip_reference.county, excluded.county),
       state = coalesce(auth.zip_reference.state, excluded.state), updated_at = now()`,
    [zip, place.place_id, place.lat, place.lng, place.city, place.county, place.state, listState,
      place.country && /^[A-Z]{2}$/.test(place.country) ? place.country : null]);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Google files the US territories as countries of their own, so a zip there is
// asked for with its territory's code, not US
const OWN_COUNTRY = new Set(['PR', 'VI', 'GU', 'AS', 'MP']);
export function countryOf(state: string): string {
  return OWN_COUNTRY.has(state) ? state : 'US';
}

async function ask(zips: { zip: string; state: string }[]): Promise<(ZipPlace | null)[]> {
  return Promise.all(zips.map((z) => geocodeZip(z.zip, countryOf(z.state))));
}

// One run: up to RUN_MS of lookups. Answers whether there is more to do.
async function runOnce(stopping: () => boolean): Promise<boolean> {
  const s = await loadSettings();
  if (!s.key) return false;
  const zips = zipList();
  await pool.query(`insert into auth.zip_lookup (total) values ($1) on conflict (id) do nothing`, [zips.length]);
  const { rows } = await pool.query(`select state, cursor, last_error_at from auth.zip_lookup`);
  const job = rows[0];
  if (!job || job.state === 'done') return false;
  if (job.last_error_at && Date.now() - new Date(job.last_error_at).getTime() < RETRY_MS) return false;

  let at = nextIndex(zips, job.cursor);
  const until = Date.now() + RUN_MS;
  while (at < zips.length && Date.now() < until && !stopping()) {
    const batch = zips.slice(at, at + BATCH);
    const { rows: known } = await pool.query<{ zip: string }>(
      `select zip from auth.zip_reference where zip = any($1) and place_id is not null and lat is not null
         and city is not null and county is not null and state is not null`,
      [batch.map((z) => z.zip)]);
    const skip = new Set(known.map((k) => k.zip));
    const asking = batch.filter((z) => !skip.has(z.zip));
    let answers: (ZipPlace | null)[];
    try {
      answers = await ask(asking);
    } catch (err) {
      // stop here; the same zips are asked again after RETRY_MS, or when a key is saved
      await pool.query(`update auth.zip_lookup set last_error = left($1, 500), last_error_at = now(), updated_at = now()`,
        [(err as Error).message || 'Google did not answer']);
      return false;
    }
    for (let i = 0; i < asking.length; i++) await remember(asking[i].zip, asking[i].state, answers[i]);
    const found = answers.filter(Boolean).length;
    at += batch.length;
    await pool.query(
      `update auth.zip_lookup set cursor = $1, done = done + $2, found = found + $3, not_found = not_found + $4,
         skipped = skipped + $5, last_error = null, last_error_at = null, updated_at = now()`,
      [batch[batch.length - 1].zip, batch.length, found, asking.length - found, skip.size]);
    if (asking.length) await sleep(PAUSE_MS);
  }
  if (at >= zips.length) {
    // the first version asked for territory zips as US ones and Google knew
    // none of them: ask once more for those still without an outline
    const territory = zips.filter((z) => OWN_COUNTRY.has(z.state));
    const { rows: open } = await pool.query<{ zip: string }>(
      `select zip from auth.zip_reference where zip = any($1) and place_id is null`, [territory.map((z) => z.zip)]);
    const again = new Set(open.map((r) => r.zip));
    const retry = territory.filter((z) => again.has(z.zip));
    let found = 0;
    for (let i = 0; i < retry.length && !stopping(); i += BATCH) {
      const batch = retry.slice(i, i + BATCH);
      let answers: (ZipPlace | null)[];
      try {
        answers = await ask(batch);
      } catch (err) {
        await pool.query(`update auth.zip_lookup set last_error = left($1, 500), last_error_at = now(), updated_at = now()`,
          [(err as Error).message || 'Google did not answer']);
        return false;
      }
      for (let k = 0; k < batch.length; k++) await remember(batch[k].zip, batch[k].state, answers[k]);
      found += answers.filter(Boolean).length;
      await sleep(PAUSE_MS);
    }
    if (stopping()) return false;
    await pool.query(`update auth.zip_lookup set state = 'done', found = found + $1, not_found = greatest(0, not_found - $1),
      finished_at = now(), updated_at = now()`, [found]);
    return false;
  }
  return true;
}

let kick: (() => void) | null = null;

// A key was saved: forget a recent Google error and start now.
export async function zipLookupKeySaved(): Promise<void> {
  await pool.query(`update auth.zip_lookup set last_error_at = null where state = 'running'`);
  kick?.();
}

// Started by server.ts; returns the stop function. Every 30 s (or right after
// a run that left zips to do), one API process takes the lock and works.
export function startZipLookupWorker(log: { error: (o: unknown, m: string) => void }): () => void {
  let running = false;
  let stopped = false;
  let soon: ReturnType<typeof setTimeout> | null = null;
  const tick = async () => {
    if (running || stopped) return;
    running = true;
    let more = false;
    try {
      const lock = await pool.connect();
      try {
        const { rows } = await lock.query('select pg_try_advisory_lock(hashtext($1)) as ok', [LOCK]);
        if (!rows[0].ok) return;
        try {
          more = await runOnce(() => stopped);
        } finally {
          await lock.query('select pg_advisory_unlock(hashtext($1))', [LOCK]);
        }
      } finally {
        lock.release();
      }
    } catch (err) {
      log.error(err, 'zip lookup failed');
    } finally {
      running = false;
      if (more && !stopped) soon = setTimeout(tick, 1000);
    }
  };
  kick = () => { if (!running && !stopped) { if (soon) clearTimeout(soon); soon = setTimeout(tick, 0); } };
  const timer = setInterval(tick, 30_000);
  const first = setTimeout(tick, 20_000);
  return () => {
    stopped = true;
    kick = null;
    clearInterval(timer);
    clearTimeout(first);
    if (soon) clearTimeout(soon);
  };
}
