import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cardInstructions, cardSchema, peopleOnCard, type CardFields } from './card-scan.js';

test('extra card scanner fields go into the schema and the prompt', () => {
  const base = cardSchema();
  assert.ok(!('extra' in base.properties));
  assert.match(cardInstructions(), /military rank, "Dr\." or "Col\." in job_title/);

  const extra = [
    { property: 'branch', label: 'Branch or agency', hint: 'military branch or agency', options: ['US Army', 'US Navy'] },
    { property: 'rank', label: 'Rank or grade', hint: 'military rank as printed, e.g. COL, Lt Col, SGT' }
  ];
  const s = cardSchema(extra) as { required: string[]; properties: Record<string, { required?: string[]; properties?: Record<string, unknown> }> };
  assert.ok(s.required.includes('extra'));
  assert.deepEqual(s.properties.extra.required, ['branch', 'rank']);
  assert.deepEqual(Object.keys(s.properties.extra.properties ?? {}), ['branch', 'rank']);
  const text = cardInstructions(extra);
  assert.match(text, /- rank \(Rank or grade\): military rank as printed/);
  assert.match(text, /one of these values when the card matches one: US Army, US Navy/);
  // with a rank field, rank no longer goes into job_title
  assert.doesNotMatch(text, /title or rank as printed/);
  assert.doesNotMatch(text, /put a military rank, "Dr\." or "Col\." in job_title/);
  assert.match(text, /goes in extra\.rank, never in job_title/);

  // without one, job_title keeps the rank
  assert.match(cardInstructions([extra[0]]), /title or rank as printed/);
});

test('a card with two people gives the second one the shared company details', () => {
  const s = cardSchema() as { required: string[]; properties: Record<string, { items?: { required: string[] } }> };
  assert.ok(s.required.includes('more_people'));
  assert.ok(s.properties.more_people.items?.required.includes('email'));
  assert.match(cardInstructions(), /more_people/);
  const withExtra = cardSchema([{ property: 'rank', label: 'Rank', hint: '' }]) as { properties: Record<string, { items?: { required: string[] } }> };
  assert.ok(withExtra.properties.more_people.items?.required.includes('extra'));

  const blank = { first_name: '', last_name: '', job_title: '', department: '', email: '', phone: '', phone_label: '', other_phones: [], linkedin_url: '' };
  const card = {
    is_business_card: true, ...blank,
    first_name: 'Keith', last_name: 'Chaney', email: 'keith@sgc-solutions.com', phone: '(727) 281-5893',
    company: 'Southern General Contracting Solutions', website: 'www.sgc-solutions.com',
    address_street_1: '', address_street_2: '', address_city: '', address_province: '', address_postalcode: '', address_country: 'US', other_text: '',
    more_people: [
      { ...blank, first_name: 'Scott', last_name: 'Shalek', email: 'scott@sgc-solutions.com', phone: '(229) 300-5611' },
      { ...blank }
    ]
  } as CardFields;
  const others = peopleOnCard(card);
  // the empty entry is dropped
  assert.equal(others.length, 1);
  const scott = others[0];
  assert.equal(scott.first_name, 'Scott');
  assert.equal(scott.email, 'scott@sgc-solutions.com');
  assert.equal(scott.phone, '(229) 300-5611');
  assert.equal(scott.company, 'Southern General Contracting Solutions');
  assert.equal(scott.website, 'www.sgc-solutions.com');
  assert.equal(scott.address_country, 'US');
  assert.equal(scott.more_people, undefined);
  assert.deepEqual(peopleOnCard({ ...card, more_people: undefined }), []);
});
