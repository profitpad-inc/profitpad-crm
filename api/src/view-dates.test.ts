import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareAsDatetimes } from './view-dates.js';

const columns = new Set(['sent_at', 'started_at', 'renewal']);
const as = (sql: string, params: Record<string, string> = { since: 'date', to: 'date', at: 'datetime', n: 'number' }) => compareAsDatetimes(sql, params, columns);

test('a datetime compared with a date is compared with that day\'s midnight', () => {
  assert.equal(as('where e.sent_at >= :since::date and x = 1'), 'where e.sent_at >= (:since::date)::timestamptz and x = 1');
  assert.equal(as('where sent_at >= :since'), 'where sent_at >= (:since)::timestamptz');
  assert.equal(as('where sent_at < :to::date + 1 group by 1'), 'where sent_at < (:to::date + 1)::timestamptz group by 1');
  assert.equal(as("where renewal<(:to::date + interval '1 day')"), "where renewal<((:to::date + interval '1 day'))::timestamptz");
  assert.equal(as('where sent_at >= current_date - 30 and started_at < :to'), 'where sent_at >= (current_date - 30)::timestamptz and started_at < (:to)::timestamptz');
  assert.equal(as('count(*) filter (where sent_at >= :since::date) as n'), 'count(*) filter (where sent_at >= (:since::date)::timestamptz) as n');
});

test('everything else stays as it was written', () => {
  for (const sql of [
    'where close_date >= :since::date', 'where sent_at >= :at', 'where sent_at >= :n', 'where sent_at <= now()', 'where sent_at >= :since::timestamptz',
    'where sent_at >= :since::timestamp with time zone', 'where sent_at >= :since::date at time zone :tz', 'where sent_at >= :since::date::timestamptz', 'where sent_at >= :since::date - :n::int',
    "select 'sent_at >= :since and' as text"
  ]) assert.equal(as(sql), sql);
});
