import { CheckCircle2, Circle } from 'lucide-react';
import './setup-steps.css';

// What is done and what is left before a service works, at the top of its
// settings page (Sending email, Text messages).

// target: the id of the control the step is about, or of its row without
// "-row"; clicking the step scrolls to it
export interface SetupStep { done: boolean; label: string; hint: string; target: string; tag?: string }

export function SetupSteps({ steps }: { steps: SetupStep[] }) {
  const done = steps.filter((s) => s.done).length;
  return (
    <div className="setup-steps">
      <div className="setup-steps-head"><strong>Setup</strong><span className="muted">{done} of {steps.length} done</span></div>
      <ul>
        {steps.map((s) => (
          <li key={s.label} className={s.done ? 'done' : ''}>
            <button type="button" className="setup-step" onClick={() => goTo(s.target)}>
              {s.done ? <CheckCircle2 size={16} aria-label="Done" /> : <Circle size={16} aria-label="To do" />}
              <span><strong>{s.label}</strong>{s.tag && <span className="setup-step-tag">{s.tag}</span>} <span className="muted">{s.hint}</span></span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

// Scrolls a step's control into the middle of the screen and focuses it. A
// token box is gone once a token is saved: then its row.
function goTo(id: string) {
  const control = document.getElementById(id);
  const el = control ?? document.getElementById(`${id}-row`);
  if (!el) return;
  (el.closest('.setting-row') ?? el).scrollIntoView({ behavior: 'smooth', block: 'center' });
  control?.focus({ preventScroll: true });
}
