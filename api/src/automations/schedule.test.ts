import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextRun } from './schedule.js';
import { wakeTime } from './runtime.js';
import { flowOf, HANDOFF_SECTIONS, HANDOFF_TEMPLATE, handoffGaps, mermaid } from './compile.js';
import { parseScope, scopeText } from './model.js';

test('every N minutes lines up on the minute grid', () => {
  assert.equal(nextRun({ type: 'schedule', every_minutes: 15 }, new Date('2026-12-01T10:07:30Z')).toISOString(), '2026-12-01T10:15:00.000Z');
});

test('a daily time in a timezone', () => {
  // 09:00 in Toronto is 14:00 UTC in December
  assert.equal(nextRun({ type: 'schedule', at: '09:00', timezone: 'America/Toronto' }, new Date('2026-12-01T15:00:00Z')).toISOString(), '2026-12-02T14:00:00.000Z');
});

test('weekdays only', () => {
  // 2026-12-05 is a Saturday: the next weekday run is Monday the 7th
  assert.equal(nextRun({ type: 'schedule', at: '08:30', days: ['mon', 'tue', 'wed', 'thu', 'fri'] }, new Date('2026-12-04T09:00:00Z')).toISOString(), '2026-12-07T08:30:00.000Z');
});

test('delays read words, numbers, objects and dates', () => {
  const now = Date.parse('2026-12-01T00:00:00Z');
  assert.equal(wakeTime('3 days', now).toISOString(), '2026-12-04T00:00:00.000Z');
  assert.equal(wakeTime({ hours: 2, minutes: 30 }, now).toISOString(), '2026-12-01T02:30:00.000Z');
  assert.equal(wakeTime(60_000, now).toISOString(), '2026-12-01T00:01:00.000Z');
  assert.equal(wakeTime('2026-12-10T09:00:00Z', now).toISOString(), '2026-12-10T09:00:00.000Z');
  assert.throws(() => wakeTime('soon', now));
});

test('the flowchart follows steps, delays and branches', () => {
  const src = `
    import { step, delay, branch } from '@pcrm/automation';
    export default async function run(ctx) {
      const owner = await step('Find owner', async () => 1);
      // step('commented out', ...)
      await branch('Has an email?', !!ctx.record.email, {
        yes: async () => { await step("Send welcome", async () => 2); },
        no: async () => step('Create task', async () => 3)
      });
      await delay('Wait 3 days', '3 days');
      await step(\`Follow up\`, async () => 4);
    }`;
  const flow = flowOf(src);
  assert.deepEqual(flow.map((n) => n.kind + ':' + n.name), ['step:Find owner', 'branch:Has an email?', 'delay:Wait 3 days', 'step:Follow up']);
  const b = flow[1] as Extract<(typeof flow)[number], { kind: 'branch' }>;
  // each node knows the lines its call spans, for highlighting it in the code
  assert.deepEqual([flow[0].line, flow[0].end_line], [4, 4]);
  assert.deepEqual([b.line, b.end_line], [6, 9]);
  assert.deepEqual(b.yes.map((n) => n.name), ['Send welcome']);
  assert.deepEqual(b.no.map((n) => n.name), ['Create task']);
  const chart = mermaid(['When a deal is updated'], flow);
  assert.match(chart, /^flowchart TD/);
  assert.match(chart, /\|yes\|/);
  assert.match(chart, /Wait: Wait 3 days/);
});

test('a handoff needs every section, filled in', () => {
  assert.equal(handoffGaps('# Qualified deal task\nCreates a proposal task.').length, HANDOFF_SECTIONS.length);
  assert.equal(handoffGaps(HANDOFF_TEMPLATE).length, HANDOFF_SECTIONS.length, 'the template alone is not a handoff');
  const full = ['## Why', 'Owners forget proposals.', '## Triggers', 'A deal becomes qualified.', '## What it does', '1. Creates a task for the owner.',
    '## Reads and writes', 'Reads deals, writes tasks.', '## Edge cases', 'Deals without an owner: no task.', '## Change log', '- 2026-11-30: first version'].join('\n');
  assert.deepEqual(handoffGaps(full), []);
  assert.match(handoffGaps(full.replace('## Edge cases\nDeals without an owner: no task.', '## Edge cases\n'))[0], /^Edge cases/);
});

test('scopes parse and print back', () => {
  for (const s of ['deals:read', 'tasks:create', 'connection:stripe', 'fetch:api.example.com', 'mailbox:send:record_owner', 'notify_users', 'ai', 'automation:enrich-company']) {
    assert.equal(scopeText(parseScope(s)), s);
  }
  assert.throws(() => parseScope('deals:own'));
  assert.throws(() => parseScope('fetch:http://x'));
});
