import { useEffect, useId, useRef, useState } from 'react';
import { displayPhone } from '../lib/phone-display';
import { composePhone, regionForNumber, regionLabel, regionShort, type PhoneRegions } from '../public/phone-regions';
import { Select } from './Select';

// What the API's phone check answers (POST /v1/phone/validate)
export interface PhoneResult {
  valid: boolean;
  // e.g. +1 888-234-5678 ext9
  display: string | null;
  region?: string | null;
  reason: string | null;
}

// Where the country list and the check come from: the API in the CRM, the
// page (bridge calls) in a custom view's frame, which has no network.
export interface PhoneSource {
  regions: () => Promise<PhoneRegions>;
  check: (number: string) => Promise<PhoneResult>;
}

// Phone properties: a country picker and the number. A number typed without
// + gets the picked country's code in front (composePhone); the API checks
// it with Google's libphonenumber and stores +18882345678ext9. Commits when
// focus leaves both controls, not when moving between them. With check (forms
// that save later, like Create), leaving them also checks the number: a valid
// one is shown formatted (+1 888-234-5678 ext9) and its country picked, an
// invalid one gets a message under the box.
// The number box's error is tied to it (aria-describedby) and goes away as
// soon as the number is typed into again, so a fixed number never keeps a
// stale message.
export function PhoneInput({ value, onChange, autoFocus, onCommit, source, check, classes, ariaLabel, placeholder = '888-234-5678 ext9' }: {
  // the number box's name for screen readers ("Phone 1"); the country picker is "Country"
  ariaLabel?: string;
  placeholder?: string;
  value: string;
  onChange: (v: string) => void;
  autoFocus?: boolean;
  onCommit?: (value?: string) => void;
  source: PhoneSource;
  check?: boolean;
  classes?: { input?: string; select?: string; error?: string };
}) {
  const [regions, setRegions] = useState<PhoneRegions | null>(null);
  const [region, setRegion] = useState<string>('');
  // a stored number (+18882345678ext9) starts formatted (+1 888-234-5678 ext9)
  const [text, setText] = useState(() => (value ? displayPhone(value) : value));
  const [error, setError] = useState<string | null>(null);
  const errorId = useId();
  // the latest text, for check answers that come back after more typing
  const textRef = useRef(text);
  textRef.current = text;

  useEffect(() => {
    let live = true;
    source.regions().then((r) => {
      if (!live) return;
      setRegions(r);
      const guess = regionForNumber(value, r.regions, r.default);
      setRegion((cur) => cur || (guess ?? r.default));
      // a calling code several countries share (+1 is the US, Canada and
      // the Caribbean) only gives a guess; the check knows the area code
      const code = r.regions.find((x) => x.region === guess)?.code;
      if (!value || !guess || r.regions.filter((x) => x.code === code).length < 2) return;
      source.check(value).then((res) => {
        if (!live || !res.valid || !res.region || res.region === guess) return;
        if (!r.regions.some((x) => x.region === res.region)) return;
        // only if the picker still shows the guess (not picked by hand since)
        setRegion((cur) => (cur === guess ? res.region! : cur));
      }).catch(() => undefined);
    }).catch(() => undefined);
    return () => { live = false; };
    // only the starting value picks the region
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const picked = regions?.regions.find((r) => r.region === region);
  const emit = (t: string, r = picked) => {
    const composed = composePhone(t, r);
    onChange(composed);
    return composed;
  };

  async function checkNow() {
    const typed = text;
    const composed = composePhone(typed, picked);
    if (!composed) {
      setError(null);
      return;
    }
    let result: PhoneResult;
    try {
      result = await source.check(composed);
    } catch {
      return; // offline or refused: the save checks it again
    }
    // changed while we asked
    if (typed !== textRef.current) return;
    if (result.valid && result.display) {
      setText(result.display);
      textRef.current = result.display;
      if (result.region && regions?.regions.some((r) => r.region === result.region)) setRegion(result.region);
      onChange(result.display);
      setError(null);
    } else {
      setError(`Not a valid phone number${result.reason ? ` (${result.reason})` : ''}`);
    }
  }
  return (
    <>
      <div
        className="phone-input"
        onBlur={(e) => {
          if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
          if (onCommit) onCommit(composePhone(text, picked));
          if (check) checkNow();
        }}
      >
        <input
          type="tel"
          className={classes?.input}
          value={text}
          autoFocus={autoFocus}
          placeholder={placeholder}
          aria-label={ariaLabel}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          onChange={(e) => {
            setText(e.target.value);
            setError(null);
            emit(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && onCommit) onCommit(composePhone(text, picked));
          }}
        />
        {regions && (
          // the closed picker shows the flag; the open list has the names. It
          // comes after the number in the page so that a click on the field's
          // <label> goes to the number, not the picker; CSS draws it on the left.
          <Select
            className={['phone-country', classes?.select].filter(Boolean).join(' ')}
            value={region}
            face={regionShort(picked)}
            aria-label="Country"
            options={regions.regions.map((r) => ({ value: r.region, label: regionLabel(r) }))}
            onChange={(v) => {
              setRegion(v);
              emit(text, regions.regions.find((r) => r.region === v));
            }}
          />
        )}
      </div>
      {error && <div id={errorId} className={classes?.error ?? 'error prop-error'} role="alert">{error}</div>}
    </>
  );
}
