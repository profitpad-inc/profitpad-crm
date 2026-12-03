import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { cleanAnswers, conditionMet, scoreGroup, surveyColumns, type FormDefinition } from './forms.js';
import { editToken, readEditToken, readSurveyToken, scoreButtonsHtml, surveyRefs, surveyToken } from './survey-links.js';
import { headline, summarizeScores } from './surveys.js';

process.env.MASTER_ENCRYPTION_KEY = randomBytes(32).toString('base64');

const NPS: FormDefinition = {
  survey: { type: 'nps', resurvey_days: 90 },
  fields: [
    { name: 'score', label: 'How likely?', type: 'rating', required: true, scale: { min: 0, max: 10 }, style: 'numbers' },
    { name: 'comment', label: 'Why?', type: 'textarea', required: false },
    { name: 'fix', label: 'What should we fix?', type: 'textarea', required: false, conditions: [{ field: 'score', operator: 'is_at_most', value: '6' }] },
    { name: 'contact_email', label: 'Email', type: 'text', required: true, format: 'email', property: { object: 'contacts', name: 'email' } }
  ],
  submit_label: 'Send',
  success_message: 'Thanks'
};

test('score groups', () => {
  assert.deepEqual([0, 6, 7, 8, 9, 10].map((n) => scoreGroup('nps', n)), ['detractor', 'detractor', 'passive', 'passive', 'promoter', 'promoter']);
  assert.deepEqual([1, 2, 3, 4, 5].map((n) => scoreGroup('csat', n)), ['dissatisfied', 'dissatisfied', 'neutral', 'satisfied', 'satisfied']);
});

test('headline numbers', () => {
  // 2 promoters, 1 passive, 1 detractor: (2 - 1) / 4 = 25
  assert.equal(headline('nps', [10, 9, 7, 3]), 25);
  assert.equal(headline('nps', [0, 1]), -100);
  assert.equal(headline('csat', [5, 4, 3, 1]), 50);
  assert.equal(headline('nps', []), null);
});

test('results summary: groups, distribution and a 12 month trend', () => {
  const now = new Date('2026-12-15T00:00:00Z');
  const rows = [
    { score: 10, submitted_at: '2026-12-01T00:00:00Z' },
    { score: 2, submitted_at: '2026-12-02T00:00:00Z' },
    { score: 8, submitted_at: '2026-11-20T00:00:00Z' }
  ];
  const r = summarizeScores('nps', '90d', rows, now);
  assert.equal(r.responses, 3);
  assert.equal(r.score, 0);
  assert.equal(r.average, 6.7);
  assert.deepEqual(r.groups.map((g) => [g.group, g.count]), [['promoter', 1], ['passive', 1], ['detractor', 1]]);
  assert.equal(r.distribution.length, 11);
  assert.equal(r.distribution[10].count, 1);
  assert.equal(r.trend.length, 12);
  assert.deepEqual(r.trend.at(-1), { month: '2026-12', responses: 2, score: 0 });
  assert.deepEqual(r.trend.at(-2), { month: '2026-11', responses: 1, score: 0 });
  assert.equal(r.trend[0].month, '2026-01');
});

test('survey link tokens are signed for one contact, form and record', () => {
  const t = surveyToken('aaaaaaaaaa', 'bbbbbbbbbb', { object: 'tickets', id: 'cccccccccc' })!;
  assert.deepEqual(readSurveyToken(t), { contactId: 'aaaaaaaaaa', formId: 'bbbbbbbbbb', about: { object: 'tickets', id: 'cccccccccc' } });
  assert.deepEqual(readSurveyToken(surveyToken('aaaaaaaaaa', 'bbbbbbbbbb')), { contactId: 'aaaaaaaaaa', formId: 'bbbbbbbbbb', about: null });
  // another contact, form or record with the same signature is refused
  const [, form, about, mac] = t.split('.');
  assert.equal(readSurveyToken(`dddddddddd.${form}.${about}.${mac}`), null);
  assert.equal(readSurveyToken(`aaaaaaaaaa.dddddddddd.${about}.${mac}`), null);
  assert.equal(readSurveyToken(`aaaaaaaaaa.${form}.0.${mac}`), null);
  assert.equal(readSurveyToken('nonsense'), null);
  assert.equal(readSurveyToken(undefined), null);
});

test('edit tokens expire after 24 hours', () => {
  const now = Date.parse('2026-12-02T00:00:00Z');
  const t = editToken('eeeeeeeeee', now)!;
  assert.equal(readEditToken(t, now + 3600_000), 'eeeeeeeeee');
  assert.equal(readEditToken(t, now + 25 * 3600_000), null);
  assert.equal(readEditToken(t.replace('eeeeeeeeee', 'ffffffffff'), now), null);
});

test('without a master key there are no personal links', () => {
  const saved = process.env.MASTER_ENCRYPTION_KEY;
  delete process.env.MASTER_ENCRYPTION_KEY;
  try {
    assert.equal(surveyToken('aaaaaaaaaa', 'bbbbbbbbbb'), null);
  } finally {
    process.env.MASTER_ENCRYPTION_KEY = saved;
  }
});

test('score answers are checked against the scale', () => {
  const skip = new Set(['contact_email']);
  assert.deepEqual(cleanAnswers(NPS, { score: '9', comment: 'Great' }, skip), { score: 9, comment: 'Great' });
  assert.throws(() => cleanAnswers(NPS, { score: 11 }, skip), /score from 0 to 10/);
  assert.throws(() => cleanAnswers(NPS, { score: 7.5 }, skip), /score from 0 to 10/);
  assert.throws(() => cleanAnswers(NPS, {}, skip), /is required/);
});

test('a personal link skips the Email question; without one it is required', () => {
  assert.throws(() => cleanAnswers(NPS, { score: 9 }), /Email is required/);
  assert.throws(() => cleanAnswers(NPS, { score: 9, contact_email: 'a@b.co' }, new Set(['contact_email'])), /unknown fields/);
});

test('conditions on the score', () => {
  assert.equal(conditionMet({ field: 'score', operator: 'is_at_most', value: '6' }, 6), true);
  assert.equal(conditionMet({ field: 'score', operator: 'is_at_most', value: '6' }, 7), false);
  assert.equal(conditionMet({ field: 'score', operator: 'is_at_least', value: '9' }, 9), true);
  const skip = new Set(['contact_email']);
  // the low-score question is dropped for a high score
  assert.deepEqual(cleanAnswers(NPS, { score: 9, fix: 'x' }, skip), { score: 9 });
  assert.deepEqual(cleanAnswers(NPS, { score: 3, fix: 'Speed' }, skip), { score: 3, fix: 'Speed' });
});

test('submission survey columns', () => {
  assert.deepEqual(surveyColumns(NPS, { score: 6, comment: 'Slow' }), { survey_type: 'nps', score: 6, score_group: 'detractor', comment: 'Slow' });
  assert.deepEqual(surveyColumns(NPS, { score: 10 }), { survey_type: 'nps', score: 10, score_group: 'promoter', comment: null });
  assert.deepEqual(surveyColumns({ ...NPS, survey: undefined }, { score: 10 }), {});
});

test('Liquid survey references', () => {
  assert.deepEqual(surveyRefs('{{ survey.nps_q1.buttons }} and {{ survey["csat-tickets"].url }}', '{% if survey.nps_q1.due %}'), ['nps_q1', 'csat-tickets']);
  assert.deepEqual(surveyRefs('no surveys here', null), []);
});

test('score buttons: one link per score, ends labelled', () => {
  const html = scoreButtonsHtml((n) => `https://crm.example/p/form/#k?t=x&score=${n}`, 'csat', { lowLabel: 'Bad', highLabel: 'Good' })!;
  assert.equal((html.match(/<a /g) ?? []).length, 5);
  assert.match(html, /score=1"/);
  assert.match(html, /score=5"/);
  assert.match(html, /Bad/);
  assert.match(html, /&amp;score=3/);
  assert.equal(scoreButtonsHtml(() => null, 'nps'), null);
});
