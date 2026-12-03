import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chooseRoute, countyKey, keepsOwner, stateKey, normalizeZip, plainValue, resolveTrack, type Route, type Track, type TrackRule } from './resolve.js';

// Run with: npm test (tsx --test)

test('zip: US zips are cut to five digits', () => {
  assert.equal(normalizeZip('94110'), '94110');
  assert.equal(normalizeZip(' 94110 '), '94110');
  assert.equal(normalizeZip('94110-1234'), '94110');
  assert.equal(normalizeZip('94110 1234'), '94110');
  assert.equal(normalizeZip('941101234'), '94110');
  assert.equal(normalizeZip(94110), '94110');
});

test('zip: other postal codes are kept, upper case with single spaces', () => {
  assert.equal(normalizeZip('m5v  2t6'), 'M5V 2T6');
  assert.equal(normalizeZip('SW1A 1AA'), 'SW1A 1AA');
});

test('zip: empty and nonsense are not zips', () => {
  assert.equal(normalizeZip(''), null);
  assert.equal(normalizeZip('   '), null);
  assert.equal(normalizeZip(null), null);
  assert.equal(normalizeZip(undefined), null);
  assert.equal(normalizeZip('n/a!'), null);
  assert.equal(normalizeZip('a zip code that is far too long'), null);
  assert.equal(normalizeZip({}), null);
});

test('plain value: dropdown lists give their first choice', () => {
  assert.equal(plainValue(['Professional']), 'Professional');
  assert.equal(plainValue('Family'), 'Family');
  assert.equal(plainValue([]), null);
  assert.equal(plainValue(null), null);
});

const tracks: Track[] = [{ key: 'inquirer', label: 'Inquirer' }, { key: 'referrer', label: 'Referrer' }, { key: 'hummingbird', label: 'Hummingbird' }];
const rules: TrackRule[] = [{ value: 'Professional', track: 'referrer' }];

test('track: the named one, then the property, then the first', () => {
  assert.equal(resolveTrack(tracks, rules, 'hummingbird', ['Professional']), 'hummingbird');
  assert.equal(resolveTrack(tracks, rules, null, ['Professional']), 'referrer');
  assert.equal(resolveTrack(tracks, rules, null, 'professional'), 'referrer');
  assert.equal(resolveTrack(tracks, rules, null, ['Family member']), 'inquirer');
  assert.equal(resolveTrack(tracks, rules, null, null), 'inquirer');
});

test('track: unknown names fall back', () => {
  assert.equal(resolveTrack(tracks, rules, 'nope', null), 'inquirer');
  assert.equal(resolveTrack(tracks, [{ value: 'Professional', track: 'gone' }], null, 'Professional'), 'inquirer');
  assert.equal(resolveTrack([], [], null, null), 'default');
});

const route = (id: number, territoryId: number | null, track: string, over: Partial<Route> = {}): Route => ({
  id, territoryId, track, userId: `000000000${id}`, rotationId: null, bookingPageId: null, ...over
});
const routes: Route[] = [
  route(1, 10, 'inquirer'),
  route(2, 10, 'referrer', { userId: null, rotationId: 5 }),
  route(3, 20, 'inquirer', { userId: null }),
  route(4, null, 'inquirer'),
  route(5, 20, 'referrer', { userId: null, bookingPageId: 'aaaaaaaaaa' })
];

test('route: the territory and track', () => {
  assert.deepEqual(chooseRoute(routes, 10, 'inquirer'), { route: routes[0], fallback: false });
  assert.deepEqual(chooseRoute(routes, 10, 'referrer'), { route: routes[1], fallback: false });
});

test('route: an empty route counts as missing, so the fallback is used', () => {
  assert.deepEqual(chooseRoute(routes, 20, 'inquirer'), { route: routes[3], fallback: true });
});

test('route: a booking page alone is a route', () => {
  assert.deepEqual(chooseRoute(routes, 20, 'referrer'), { route: routes[4], fallback: false });
});

test('route: an unknown zip gets the fallback for its track', () => {
  assert.deepEqual(chooseRoute(routes, null, 'inquirer'), { route: routes[3], fallback: true });
});

test('route: no route and no fallback for the track', () => {
  assert.equal(chooseRoute(routes, null, 'referrer'), null);
  assert.equal(chooseRoute(routes, 10, 'hummingbird'), null);
  assert.equal(chooseRoute([], 10, 'inquirer'), null);
});

test('owner: kept unless the map always reroutes', () => {
  assert.equal(keepsOwner('if_unowned', '0000000001'), true);
  assert.equal(keepsOwner('never', '0000000001'), true);
  assert.equal(keepsOwner('always', '0000000001'), false);
  assert.equal(keepsOwner('if_unowned', '0000000001', true), false);
  assert.equal(keepsOwner('if_unowned', null), false);
});

test('geocoding: a zip result gives its place, point, city, county and state', async () => {
  const { zipPlaceFrom } = await import('../address.js');
  const place = zipPlaceFrom('94110', {
    place_id: 'ChIJtest',
    geometry: { location: { lat: 37.75, lng: -122.41 } },
    address_components: [
      { long_name: '94110', short_name: '94110', types: ['postal_code'] },
      { long_name: 'San Francisco', short_name: 'SF', types: ['locality', 'political'] },
      { long_name: 'San Francisco County', short_name: 'San Francisco County', types: ['administrative_area_level_2', 'political'] },
      { long_name: 'California', short_name: 'CA', types: ['administrative_area_level_1', 'political'] },
      { long_name: 'United States', short_name: 'US', types: ['country', 'political'] }
    ]
  });
  assert.deepEqual(place, { zip: '94110', place_id: 'ChIJtest', lat: 37.75, lng: -122.41, city: 'San Francisco', county: 'San Francisco County', state: 'CA', country: 'US' });
  assert.equal(zipPlaceFrom('00000', undefined), null);
});

test('geocoding: only a rooftop or street-range result counts as placing an address', async () => {
  const { addressPointFrom } = await import('../address.js');
  const at = (type: string) => addressPointFrom({ formatted_address: '1 Main St', geometry: { location: { lat: 37.7, lng: -122.4 }, location_type: type } });
  assert.deepEqual(at('ROOFTOP'), { lat: 37.7, lng: -122.4, precise: true, formatted: '1 Main St', county: null, state: null, zip: null });
  // the county, state and zip Google names for the address
  const full = addressPointFrom({
    formatted_address: '1 Main St', geometry: { location: { lat: 37.7, lng: -122.4 }, location_type: 'ROOFTOP' },
    address_components: [
      { long_name: 'Alameda County', short_name: 'Alameda County', types: ['administrative_area_level_2', 'political'] },
      { long_name: 'California', short_name: 'CA', types: ['administrative_area_level_1', 'political'] },
      { long_name: '94601', short_name: '94601', types: ['postal_code'] }
    ]
  });
  assert.deepEqual([full?.county, full?.state, full?.zip], ['Alameda County', 'CA', '94601']);
  assert.equal(at('RANGE_INTERPOLATED')?.precise, true);
  assert.equal(at('GEOMETRIC_CENTER')?.precise, false);
  assert.equal(at('APPROXIMATE')?.precise, false);
  assert.equal(addressPointFrom(undefined), null);
});

test('address line: needs a street; the other parts are added when present', async () => {
  const { addressLine } = await import('./service.js');
  const group = { object: 'contacts', street_1: 's1', city: 'city', province: 'prov', postal_code: 'zip', country: 'country' };
  assert.equal(addressLine(group, { s1: '1 Main St', city: 'Oakland', prov: ['CA'], zip: '94601', country: null }), '1 Main St, Oakland, CA, 94601');
  assert.equal(addressLine(group, { s1: '  ', city: 'Oakland', zip: '94601' }), null);
  assert.equal(addressLine(group, { city: 'Oakland' }), null);
});

test('county: matched by its name without the kind of county, any case', () => {
  assert.equal(countyKey('Alameda County'), 'alameda');
  assert.equal(countyKey('  alameda  '), 'alameda');
  assert.equal(countyKey('Orleans Parish'), 'orleans');
  assert.equal(countyKey('Juneau City and Borough'), 'juneau');
  assert.equal(countyKey('St. Louis County'), 'st. louis');
  assert.equal(countyKey('County Line'), 'county line');
  assert.equal(countyKey(''), null);
  assert.equal(countyKey(null), null);
});

test('state: a code, upper case', () => {
  assert.equal(stateKey('ca'), 'CA');
  assert.equal(stateKey(' CA '), 'CA');
  assert.equal(stateKey('California'), null);
  assert.equal(stateKey(null), null);
});
