import { test } from 'node:test';
import assert from 'node:assert/strict';
import { routingColumns } from './forms.js';
import type { RouteResult } from './territories/service.js';

const route = (over: Partial<RouteResult>): RouteResult => ({
  id: 1, status: 'assigned', zip: '94946', matched: true, territory_id: 7, territory: 'California', track: 'sales',
  fallback: false, owner: 'u1', owner_name: 'Chris', booking_page_id: 'bp1', reason: null, ...over
});

test('a form without routing writes nothing', () => {
  assert.deepEqual(routingColumns(null, null), {});
});

test('territory, owner and the booking page offered', () => {
  assert.deepEqual(routingColumns(route({}), 'intro-call'),
    { routed_territory: 'California', routed_owner: 'u1', routed_booking_page_id: 'bp1' });
});

test('no booking page when none was offered', () => {
  assert.deepEqual(routingColumns(route({}), null), { routed_territory: 'California', routed_owner: 'u1' });
});

test('the fallback is named Everywhere else', () => {
  assert.deepEqual(routingColumns(route({ territory: null, territory_id: null, matched: false, fallback: true }), null),
    { routed_territory: 'Everywhere else', routed_owner: 'u1' });
});

test('no route: no territory and no owner', () => {
  assert.deepEqual(routingColumns(route({ status: 'no_route', territory: null, owner: null, owner_name: null, booking_page_id: null }), null), {});
});
