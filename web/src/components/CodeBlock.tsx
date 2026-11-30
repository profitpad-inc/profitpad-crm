import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Check, ChevronDown, ChevronRight, Copy } from 'lucide-react';
import { findFolds, type CodeLang } from '../lib/code-folds';

// How the copy buttons write to the clipboard. The view frame (sandboxed, no
// clipboard access) swaps in its bridge call, so the CRM page copies for it.
let copyText: (text: string) => Promise<unknown> = (text) => navigator.clipboard.writeText(text);
export function setCopyText(fn: (text: string) => Promise<unknown>) {
  copyText = fn;
}

// Copies text, showing a tick for a moment. Sits in the top right corner of a
// code box (the box is position: relative).
export function CopyCodeButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);
  async function copy() {
    try {
      await copyText(text);
      setCopied(true);
    } catch {
      // clipboard blocked; nothing to show
    }
  }
  return (
    <button type="button" className="code-copy" onClick={copy} title={copied ? 'Copied' : 'Copy code'} aria-label={copied ? 'Copied' : 'Copy code'}>
      {copied ? <Check size={14} /> : <Copy size={14} />}
    </button>
  );
}

// Code with line numbers (left out when copying) and VS Code style folding:
// a chevron beside a line that opens a block hides the block, and the dots
// after a folded line open it again. Unwrapped, long lines scroll sideways and
// the numbers stay put; wrapped, a long line keeps one number. The copy
// button always copies the whole text, folded parts included.
// highlight: a line (1-based) or a range of lines [first, last] to mark and
// scroll to, such as the step picked on an automation's flowchart.
export function CodeBlock({ text, wrap, lang, className, style, highlight }: { text: string; wrap: boolean; lang: CodeLang; className?: string; style?: CSSProperties; highlight?: number | [number, number] | null }) {
  const lines = useMemo(() => text.split('\n'), [text]);
  const preRef = useRef<HTMLPreElement>(null);
  const [hiFrom, hiTo] = Array.isArray(highlight) ? highlight : highlight ? [highlight, highlight] : [0, 0];
  useEffect(() => {
    if (!hiFrom) return;
    // the whole range in view when it fits, else its start
    const first = preRef.current?.querySelector(`[data-line="${hiFrom}"]`);
    const last = preRef.current?.querySelector(`[data-line="${hiTo}"]`);
    const tall = first && last ? last.getBoundingClientRect().bottom - first.getBoundingClientRect().top : 0;
    first?.scrollIntoView({ block: tall > window.innerHeight * 0.6 ? 'start' : 'center', behavior: 'smooth' });
  }, [hiFrom, hiTo, text]);
  const folds = useMemo(() => findFolds(text, lang), [text, lang]);
  const [folded, setFolded] = useState<Set<number>>(() => new Set());
  useEffect(() => setFolded(new Set()), [text]);

  const toggle = (i: number) =>
    setFolded((prev) => {
      const next = new Set(prev);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });

  const rows = [];
  for (let i = 0; i < lines.length; i++) {
    // the click handlers need this line's index; i itself jumps past a fold below
    const start = i;
    const end = folds.get(start);
    const isFolded = end !== undefined && folded.has(start);
    rows.push(
      <span key={i} data-line={i + 1} className={`code-line${isFolded ? ' folded' : ''}${i + 1 >= hiFrom && i + 1 <= hiTo ? ` highlighted${i + 1 === hiFrom ? ' hl-first' : ''}${i + 1 === hiTo ? ' hl-last' : ''}` : ''}`}>
        <span className="ln" aria-hidden>{i + 1}</span>
        <span className="fold" aria-hidden>
          {end !== undefined && (
            <button type="button" tabIndex={-1} onClick={() => toggle(start)} title={isFolded ? 'Unfold' : 'Fold'}>
              {isFolded ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
            </button>
          )}
        </span>
        <span className="lc">
          {lines[i] || (isFolded ? '' : ' ')}
          {isFolded && <button type="button" className="fold-dots" onClick={() => toggle(start)} title="Unfold">⋯</button>}
        </span>
      </span>,
    );
    if (isFolded) i = end;
  }

  return (
    <div className={`code-block${className ? ` ${className}` : ''}`}>
      <pre ref={preRef} className={`view-code numbered${wrap ? ' wrap' : ''}`} style={{ ...style, ['--gutter' as string]: `${String(lines.length).length}ch` }}>
        {rows}
      </pre>
      <CopyCodeButton text={text} />
    </div>
  );
}
