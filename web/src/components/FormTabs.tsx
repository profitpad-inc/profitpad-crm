import { useSearchParams } from 'react-router-dom';
import type { CrmRecord } from '../lib/api';
import { FormBuilder } from './FormBuilder';
import { SurveyResultsCard, useSurveyResultsShown } from './SurveyResultsCard';

// A form's middle column: the builder, and for a CSAT or NPS survey that is
// published or has answers, a Results tab beside it. The tab is in the URL
// (?form_tab=results) so a reload or a shared link keeps it.

export const FORM_TAB_PARAM = 'form_tab';
type FormTab = 'form' | 'results';

export function FormTabs({ record, onSaved }: { record: CrmRecord; onSaved: (r: CrmRecord) => void }) {
  const shown = useSurveyResultsShown(record);
  const [params, setParams] = useSearchParams();
  if (!shown) return <FormBuilder record={record} onSaved={onSaved} />;

  const tab: FormTab = params.get(FORM_TAB_PARAM) === 'results' ? 'results' : 'form';
  const tabs: { key: FormTab; label: string }[] = [{ key: 'form', label: 'Form' }, { key: 'results', label: 'Results' }];
  // each switch is its own history entry, so back returns to the other tab
  const showTab = (t: FormTab) => {
    if (t === tab) return;
    setParams((prev) => {
      const next = new URLSearchParams(prev);
      if (t === 'form') next.delete(FORM_TAB_PARAM);
      else next.set(FORM_TAB_PARAM, t);
      return next;
    });
  };

  return (
    <div className="form-tabs-wrap">
      <div className="tabs form-tabs" role="tablist" aria-label="Form">
        {tabs.map((t) => (
          <div key={t.key} className={`tab${tab === t.key ? ' active' : ''}`}>
            <button role="tab" aria-selected={tab === t.key} onClick={() => showTab(t.key)}>{t.label}</button>
          </div>
        ))}
      </div>
      {tab === 'form' ? <FormBuilder record={record} onSaved={onSaved} /> : <SurveyResultsCard record={record} />}
    </div>
  );
}
