import { useEffect, useState } from 'react';
import type { PhoneResult } from '../components/PhoneInput';
import { APP_PHONE } from '../components/ui';

// A US or Canada number for texting, checked while it is typed: the Twilio
// number (Settings > Text messages) and a contact's (the Texts tab).

// Checks the number while it is typed, a moment after each key, with the same
// check the API makes when it is saved. A number that is only unfinished is
// not called wrong until the box is left.
type NumberCheck = { number: string; problem: string | null; unfinished: boolean; display: string | null };
export function useNumberCheck(number: string, saved: string) {
  const [result, setResult] = useState<NumberCheck | null>(null);
  const [left, setLeft] = useState(false);
  const typed = number.trim();
  const same = typed === saved;
  useEffect(() => {
    if (!typed || same) return;
    let live = true;
    const t = setTimeout(() => {
      APP_PHONE.check(typed).then((res) => { if (live) setResult(numberProblem(typed, res)); })
        .catch(() => {}); // offline or refused: saving checks it again
    }, 250);
    return () => { live = false; clearTimeout(t); };
  }, [typed, same]);
  const current = typed && !same && result?.number === typed ? result : null;
  return {
    wrong: !!current?.problem,
    shown: current?.problem && (left || !current.unfinished) ? current.problem : null,
    display: current?.display ?? null,
    onFocus: () => setLeft(false),
    onBlur: () => setLeft(true)
  };
}
function numberProblem(number: string, res: PhoneResult): NumberCheck {
  const digits = number.replace(/\D/g, '');
  const unfinished = !res.valid && digits.length < (/^\+?\s*1/.test(number) ? 11 : 10);
  const problem = !res.valid ? `Not a valid phone number${res.reason ? ` (${res.reason})` : ''}.`
    : res.region !== 'US' && res.region !== 'CA' ? 'Enter a US or Canada number.' : null;
  return { number, problem, unfinished, display: problem ? null : res.display };
}
