import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Gauge } from 'lucide-react';
import { api, type CrmRecord } from '../lib/api';
import { useLiveVersion } from '../lib/live';
import { Loading } from './Loading';
import { Select } from './Select';
import { McpNotice } from './McpNotice';
import './survey-results.css';

// Results of a CSAT or NPS survey form (api/src/surveys.ts): the headline
// score, the split into score groups, the score distribution, a 12 month
// trend and the latest comments. Follow-up on low scores is an automation,
// which the card suggests. Nothing shows for standard forms.

type SurveyType = 'csat' | 'nps';
interface Results {
  type: SurveyType;
  period: string;
  responses: number;
  score: number | null;
  average: number | null;
  groups: { group: string; count: number; percent: number }[];
  distribution: { score: number; count: number }[];
  trend: { month: string; responses: number; score: number | null }[];
  comments: { submission_id: string; submitted_at: string; score: number; group: string; comment: string; contact: { id: string; name: string | null } | null }[];
}

const PERIODS = [
  { value: '30d', label: 'Last 30 days' }, { value: '90d', label: 'Last 90 days' },
  { value: '12m', label: 'Last 12 months' }, { value: 'all', label: 'All time' }
];
const GROUP_LABEL: Record<string, string> = {
  promoter: 'Promoters', passive: 'Passives', detractor: 'Detractors',
  satisfied: 'Satisfied', neutral: 'Neutral', dissatisfied: 'Dissatisfied'
};
// polarity: good (blue), middle (gray), bad (red); see survey-results.css
const TONE: Record<string, 'good' | 'mid' | 'bad'> = {
  promoter: 'good', passive: 'mid', detractor: 'bad', satisfied: 'good', neutral: 'mid', dissatisfied: 'bad'
};
const toneOf = (type: SurveyType, score: number) =>
  type === 'nps' ? (score >= 9 ? 'good' : score >= 7 ? 'mid' : 'bad') : score >= 4 ? 'good' : score === 3 ? 'mid' : 'bad';
const monthLabel = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString(undefined, { month: 'short', timeZone: 'UTC' });

export function surveyTypeOf(record: CrmRecord): SurveyType | null {
  const t = Array.isArray(record.properties.form_type) ? record.properties.form_type[0] : record.properties.form_type;
  return t === 'csat' || t === 'nps' ? t : null;
}

// Results show once the survey is published or has at least one answer (any
// time, not just the chosen period). null while that is still being checked.
export function useSurveyResultsShown(record: CrmRecord | null): boolean | null {
  const type = record ? surveyTypeOf(record) : null;
  const status = !record ? null : Array.isArray(record.properties.status) ? record.properties.status[0] : record.properties.status;
  const published = status === 'published';
  const id = record?.id ?? '';
  const version = useLiveVersion('forms', id);
  const [answered, setAnswered] = useState<boolean | null>(null);

  useEffect(() => {
    if (!type || published) return;
    let live = true;
    api<Results>('GET', `/v1/objects/forms/${id}/survey-results?period=all`)
      .then((r) => { if (live) setAnswered(r.responses > 0); })
      .catch(() => { if (live) setAnswered(false); });
    return () => { live = false; };
  }, [type, published, id, version]);

  if (!type) return false;
  return published || answered;
}

export function SurveyResultsCard({ record }: { record: CrmRecord }) {
  const type = surveyTypeOf(record);
  const [params, setParams] = useSearchParams();
  const period = PERIODS.some((p) => p.value === params.get('period')) ? params.get('period')! : '90d';
  // new answers are associated with the form, which the page hears about
  const version = useLiveVersion('forms', record.id);
  const [data, setData] = useState<Results | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!type) return;
    let live = true;
    setError(null);
    api<Results>('GET', `/v1/objects/forms/${record.id}/survey-results?period=${period}`)
      .then((r) => { if (live) setData(r); })
      .catch((err) => { if (live) setError((err as Error).message); });
    return () => { live = false; };
  }, [type, record.id, period, version]);

  if (!type) return null;
  const setPeriod = (v: string) => setParams((p) => {
    const next = new URLSearchParams(p);
    if (v === '90d') next.delete('period');
    else next.set('period', v);
    return next;
  }, { replace: true });

  const name = type === 'nps' ? 'NPS' : 'CSAT';
  const maxCount = Math.max(1, ...(data?.distribution.map((d) => d.count) ?? [1]));

  return (
    <div className="card survey-results">
      <div className="card-head">
        <span className="card-icon"><Gauge size={15} strokeWidth={1.75} /></span>
        <h3>Results</h3>
        <span className="survey-period">
          <Select value={period} onChange={setPeriod} aria-label="Period">
            {PERIODS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
          </Select>
        </span>
      </div>

      {error && <div className="error">{error}</div>}
      {!data && !error && <Loading inline />}
      {data && data.responses === 0 && (
        <div className="card-empty">
          No answers {period === 'all' ? 'yet' : 'in this period'}. Send the survey by email with a personal link: in an email campaign template put
          {' '}<code>{`{{ survey.${String(record.properties.slug || 'form-address')}.buttons }}`}</code>{' '}
          for one-click score buttons, or <code>.url</code> for the link. Automations get the link from
          {' '}<code>{`POST /v1/objects/forms/${record.id}/survey-link`}</code>.
        </div>
      )}
      {data && data.responses > 0 && (
        <>
          <div className="survey-stats">
            <div className="survey-hero">
              <span className="survey-hero-num">{type === 'nps' && data.score !== null && data.score > 0 ? '+' : ''}{data.score ?? '--'}{type === 'csat' ? '%' : ''}</span>
              <span className="survey-hero-label">{type === 'nps' ? 'NPS' : 'CSAT, satisfied answers'}</span>
            </div>
            <div className="survey-stat"><span>{data.responses}</span>{data.responses === 1 ? 'answer' : 'answers'}</div>
            <div className="survey-stat"><span>{data.average ?? '--'}</span>average score</div>
          </div>

          <div className="survey-split" role="img" aria-label={data.groups.map((g) => `${GROUP_LABEL[g.group]} ${g.percent}%`).join(', ')}>
            {data.groups.filter((g) => g.count > 0).map((g) => (
              <span key={g.group} className={`survey-seg tone-${TONE[g.group]}`} style={{ flexGrow: g.count }} title={`${GROUP_LABEL[g.group]}: ${g.count} (${g.percent}%)`} />
            ))}
          </div>
          <ul className="survey-legend">
            {data.groups.map((g) => (
              <li key={g.group}><span className={`survey-key tone-${TONE[g.group]}`} aria-hidden="true" />{GROUP_LABEL[g.group]} <strong>{g.percent}%</strong> <span className="muted">({g.count})</span></li>
            ))}
          </ul>

          <h4 className="survey-sub">Scores</h4>
          <div className="survey-bars" role="list">
            {data.distribution.map((d) => (
              <div key={d.score} className="survey-bar-col" role="listitem" title={`Score ${d.score}: ${d.count} ${d.count === 1 ? 'answer' : 'answers'}`} aria-label={`Score ${d.score}: ${d.count}`}>
                <div className="survey-bar-track">
                  {d.count > 0 && <div className={`survey-bar tone-${toneOf(type, d.score)}`} style={{ height: `${(d.count / maxCount) * 100}%` }} />}
                </div>
                <span className="survey-bar-label">{d.score}</span>
              </div>
            ))}
          </div>

          <h4 className="survey-sub">{name} by month</h4>
          <div className={`survey-trend${type === 'nps' ? ' signed' : ''}`} role="list">
            {data.trend.map((m) => {
              const v = m.score;
              const h = v === null ? 0 : (Math.abs(v) / 100) * (type === 'nps' ? 50 : 100);
              return (
                <div key={m.month} className="survey-trend-col" role="listitem" title={`${monthLabel(m.month)}: ${v === null ? 'no answers' : `${name} ${v}${type === 'csat' ? '%' : ''}, ${m.responses} ${m.responses === 1 ? 'answer' : 'answers'}`}`} aria-label={`${monthLabel(m.month)}: ${v ?? 'no answers'}`}>
                  <div className="survey-trend-track">
                    {v !== null && <div className={`survey-trend-bar ${v < 0 ? 'neg' : 'pos'}`} style={{ height: `${Math.max(h, 2)}%` }} />}
                  </div>
                  <span className="survey-bar-label">{monthLabel(m.month).slice(0, 1)}</span>
                </div>
              );
            })}
          </div>

          {data.comments.length > 0 && (
            <>
              <h4 className="survey-sub">Latest comments</h4>
              <ul className="survey-comments">
                {data.comments.map((c) => (
                  <li key={c.submission_id}>
                    <span className={`survey-score tone-${TONE[c.group] ?? 'mid'}`}>{c.score}</span>
                    <div>
                      <p>{c.comment}</p>
                      <div className="small muted">
                        {c.contact ? <Link to={`/objects/contacts/${c.contact.id}`}>{c.contact.name || 'Contact'}</Link> : 'No contact'}
                        {' · '}
                        <Link to={`/objects/form_submissions/${c.submission_id}`}>{new Date(c.submitted_at).toLocaleDateString(undefined, { dateStyle: 'medium' })}</Link>
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}

      <div className="survey-followup">
        <p>
          Follow up on low scores with an <Link to="/objects/automations">automation</Link>: for example, when an answer comes in with
          the score group {type === 'nps' ? 'Detractor' : 'Dissatisfied'}, create a task for the contact owner.
        </p>
        <McpNotice kind="automations" />
      </div>
    </div>
  );
}
