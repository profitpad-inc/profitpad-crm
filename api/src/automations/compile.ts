import { createHash } from 'node:crypto';
import { Script } from 'node:vm';
import { transform } from 'sucrase';
import { badRequest } from '../errors.js';

// Automation code: one JavaScript or TypeScript module with a default export,
// async function run(ctx), that may import only @pcrm/automation. Compiled
// here to CommonJS (sucrase, cached by hash) and run in the sandbox
// (sandbox.ts). The code is never run in this process: node:vm only parses it.

export const AUTOMATION_MODULE = '@pcrm/automation';
export const MAX_SOURCE = 200_000;
export const MAX_HANDOFF = 50_000;

const compiled = new Map<string, string>();
const hash = (s: string) => createHash('sha256').update(s).digest('hex');

export function compileAutomation(source: string): string {
  if (typeof source !== 'string' || source.trim() === '') throw badRequest('the automation has no code');
  if (source.length > MAX_SOURCE) throw badRequest(`the code is longer than ${MAX_SOURCE} characters`);
  const key = hash(source);
  const hit = compiled.get(key);
  if (hit) return hit;
  let code: string;
  try {
    code = transform(source, { transforms: ['typescript', 'imports'], production: true, filePath: 'automation.ts' }).code;
  } catch (err) {
    throw badRequest(`the code does not compile: ${(err as Error).message}`);
  }
  try {
    new Script(`(function (require, exports, module) {\n${code}\n})`, { filename: 'automation.js' });
  } catch (err) {
    throw badRequest(`the code is not valid JavaScript: ${(err as Error).message}`);
  }
  // sucrase drops imports that are never used, so the source is read too
  for (const m of source.matchAll(/\b(?:from|import)\s*(['"])([^'"]+)\1/g)) {
    if (m[2] !== AUTOMATION_MODULE) throw badRequest(`automations can only import ${AUTOMATION_MODULE} (not "${m[2]}")`);
  }
  for (const m of code.matchAll(/\brequire\(\s*(['"])([^'"]+)\1\s*\)/g)) {
    if (m[2] !== AUTOMATION_MODULE) throw badRequest(`automations can only import ${AUTOMATION_MODULE} (not "${m[2]}")`);
  }
  if (/\bimport\s*\(/.test(code)) throw badRequest('dynamic import() is not available in automations');
  if (!/\bexports\.\s*default\s*=/.test(code)) throw badRequest('the code must have a default export: export default async function run(ctx) {...}');
  if (compiled.size > 500) compiled.clear();
  compiled.set(key, code);
  return code;
}

// ---- secrets in code ----------------------------------------------------------------

export const PASTE_WARNING = "Don't paste API keys or passwords in the chat or in the code. Open the link, paste the key there, then come back here.";

const WEBHOOK_URL_FOUND = (service: string) => `a ${service} webhook URL (the URL is the secret: store it as a webhook_url connection and post with connection('<name>').post({...}))`;

const SECRET_PATTERNS: [RegExp, string][] = [
  [/\bsk-(?:ant-|proj-|live_|test_)?[A-Za-z0-9_-]{20,}/, 'an API key (sk-...)'],
  [/\b(?:rk|pk)_live_[A-Za-z0-9]{16,}/, 'a Stripe live key'],
  [/\bwhsec_[A-Za-z0-9+/=]{16,}/, 'a webhook signing secret'],
  [/\bxox[abpr]-[A-Za-z0-9-]{10,}/, 'a Slack token'],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}/, 'a GitHub token'],
  [/\bAKIA[0-9A-Z]{16}\b/, 'an AWS access key'],
  [/\bAIza[0-9A-Za-z_-]{35}\b/, 'a Google API key'],
  [/\bpcrm_(?:at_)?[0-9a-f]{0,8}_?[A-Za-z0-9_-]{40,}/, 'a CRM API key'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'a private key'],
  [/\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, 'a signed token (JWT)'],
  // webhook addresses that are themselves the secret: a webhook_url connection
  [/\bhooks\.slack(?:-gov)?\.com\/(?:services|workflows|triggers)\/[A-Za-z0-9_/-]{8,}/i, WEBHOOK_URL_FOUND('Slack')],
  [/\bdiscord(?:app)?\.com\/api\/webhooks\/\d+\/[A-Za-z0-9_-]{8,}/i, WEBHOOK_URL_FOUND('Discord')],
  [/\b[a-z0-9-]+\.webhook\.office\.com\/webhookb2\/[^\s'"`]{8,}/i, WEBHOOK_URL_FOUND('Teams')],
  [/\blogic\.azure\.com[^\s'"`]*[?&]sig=[A-Za-z0-9_%-]{8,}/i, WEBHOOK_URL_FOUND('Teams or Power Automate')],
  [/\bhooks\.zapier\.com\/hooks\/catch\/\d+\/[A-Za-z0-9]{4,}/i, WEBHOOK_URL_FOUND('Zapier')],
  [/\bhook\.(?:[a-z0-9-]+\.)?(?:make|integromat)\.com\/[A-Za-z0-9]{12,}/i, WEBHOOK_URL_FOUND('Make')]
];

// A long run of random-looking characters in a string literal: likely a key.
function highEntropy(s: string): boolean {
  for (const m of s.matchAll(/['"`]([A-Za-z0-9+/_=-]{32,})['"`]/g)) {
    const v = m[1];
    if (/^[a-z_]+$/i.test(v) || /^[0-9a-f-]{36}$/i.test(v)) continue;
    const counts = new Map<string, number>();
    for (const ch of v) counts.set(ch, (counts.get(ch) ?? 0) + 1);
    let h = 0;
    for (const n of counts.values()) h -= (n / v.length) * Math.log2(n / v.length);
    if (h > 4.2 && /[0-9]/.test(v) && /[A-Z]/.test(v) && /[a-z]/.test(v)) return true;
  }
  return false;
}

// Refuses text that seems to hold a secret, with the same message the MCP
// gives about connections.
export function refuseSecrets(text: string | null | undefined, where: string, connectionsUrl: string): void {
  if (!text) return;
  for (const [re, what] of SECRET_PATTERNS) {
    if (re.test(text)) throw badRequest(`${where} seems to contain ${what}. ${PASTE_WARNING} Store it as a connection: ${connectionsUrl}, then use connection('<name>') in the code.`, { code: 'secret_in_code' });
  }
  if (highEntropy(text)) throw badRequest(`${where} has a long random string that looks like a key or password. ${PASTE_WARNING} Store it as a connection: ${connectionsUrl}. If it is not a secret, build the string another way.`, { code: 'secret_in_code' });
}

// ---- flowchart ------------------------------------------------------------------------

export type FlowNode =
  | { kind: 'step'; name: string; line: number; end_line: number }
  | { kind: 'delay'; name: string; line: number; end_line: number }
  | { kind: 'branch'; name: string; line: number; end_line: number; yes: FlowNode[]; no: FlowNode[] };

interface Tok { t: 'id' | 'str' | 'p'; v: string; i: number }

// A small tokenizer: identifiers, string literals (plain quotes only; template
// literals are skipped as a whole), punctuation. Comments and regexes are
// skipped well enough for finding step('...') calls.
function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2);
      i = end < 0 ? src.length : end + 2;
      continue;
    }
    if (ch === "'" || ch === '"') {
      let j = i + 1;
      let v = '';
      while (j < src.length && src[j] !== ch) {
        if (src[j] === '\\') {
          v += src[j + 1] ?? '';
          j += 2;
          continue;
        }
        v += src[j++];
      }
      out.push({ t: 'str', v, i });
      i = j + 1;
      continue;
    }
    if (ch === '`') {
      let j = i + 1;
      let v = '';
      let plain = true;
      while (j < src.length && src[j] !== '`') {
        if (src[j] === '\\') {
          v += src[j + 1] ?? '';
          j += 2;
          continue;
        }
        if (src[j] === '$' && src[j + 1] === '{') plain = false;
        v += src[j++];
      }
      out.push(plain ? { t: 'str', v, i } : { t: 'p', v: '`', i });
      i = j + 1;
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i;
      while (j < src.length && /[A-Za-z0-9_$]/.test(src[j])) j++;
      out.push({ t: 'id', v: src.slice(i, j), i });
      i = j;
      continue;
    }
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    out.push({ t: 'p', v: ch, i });
    i++;
  }
  return out;
}

// Every name the code uses (comments and strings left out)
export const namesIn = (source: string): Set<string> => new Set(tokenize(source).filter((t) => t.t === 'id').map((t) => t.v));

const OPEN: Record<string, string> = { '(': ')', '{': '}', '[': ']' };

// index of the token closing the bracket opened at tokens[at]
function closing(toks: Tok[], at: number): number {
  const stack: string[] = [];
  for (let k = at; k < toks.length; k++) {
    const v = toks[k].v;
    if (toks[k].t !== 'p') continue;
    if (OPEN[v]) stack.push(OPEN[v]);
    else if (v === stack[stack.length - 1]) {
      stack.pop();
      if (!stack.length) return k;
    }
  }
  return toks.length - 1;
}

export function flowOf(source: string): FlowNode[] {
  const toks = tokenize(source);
  const lineOf = (i: number) => source.slice(0, i).split('\n').length;
  const walk = (from: number, to: number): FlowNode[] => {
    const nodes: FlowNode[] = [];
    for (let k = from; k < to; k++) {
      const tk = toks[k];
      if (tk.t !== 'id' || !['step', 'delay', 'branch'].includes(tk.v)) continue;
      if (toks[k - 1]?.v === '.' || toks[k - 1]?.v === 'function') continue;
      if (toks[k + 1]?.v !== '(' || toks[k + 2]?.t !== 'str') continue;
      const end = closing(toks, k + 1);
      const name = toks[k + 2].v;
      if (tk.v !== 'branch') {
        nodes.push({ kind: tk.v as 'step' | 'delay', name, line: lineOf(tk.i), end_line: lineOf(toks[end].i) });
        k = end;
        continue;
      }
      // branch('name', cond, { yes: ..., no: ... }): the yes and no bodies
      let yes: FlowNode[] = [];
      let no: FlowNode[] = [];
      for (let m = k + 3; m < end; m++) {
        if (toks[m].t === 'id' && (toks[m].v === 'yes' || toks[m].v === 'no') && toks[m + 1]?.v === ':') {
          // the value runs to the next comma or brace at the same depth
          let n = m + 2;
          let depth = 0;
          for (; n < end; n++) {
            const v = toks[n].v;
            if (toks[n].t === 'p' && OPEN[v]) depth++;
            else if (toks[n].t === 'p' && [')', '}', ']'].includes(v)) {
              if (depth === 0) break;
              depth--;
            } else if (depth === 0 && v === ',') break;
          }
          const body = walk(m + 2, n);
          if (toks[m].v === 'yes') yes = body;
          else no = body;
          m = n - 1;
        }
      }
      nodes.push({ kind: 'branch', name, line: lineOf(tk.i), end_line: lineOf(toks[end].i), yes, no });
      k = end;
    }
    return nodes;
  };
  return walk(0, toks.length);
}

const esc = (s: string) => s.replace(/"/g, "'").replace(/[\r\n]+/g, ' ').slice(0, 80);

// A Mermaid flowchart: the triggers, then each step, delay and branch.
export function mermaid(triggers: string[], nodes: FlowNode[]): string {
  const lines = ['flowchart TD'];
  let n = 0;
  const id = () => `n${++n}`;
  const start = id();
  lines.push(`  ${start}(["${esc(triggers.length ? triggers.join(' / ') : 'Run on request')}"])`);
  const chain = (list: FlowNode[], from: string[], label?: string): string[] => {
    let prev = from;
    let first = true;
    for (const node of list) {
      const me = id();
      if (node.kind === 'step') lines.push(`  ${me}["${esc(node.name)}"]`);
      else if (node.kind === 'delay') lines.push(`  ${me}[/"Wait: ${esc(node.name)}"/]`);
      else lines.push(`  ${me}{"${esc(node.name)}"}`);
      for (const p of prev) lines.push(`  ${p} -->${first && label ? `|${label}|` : ''} ${me}`);
      first = false;
      if (node.kind === 'branch') {
        const yesEnd = chain(node.yes, [me], 'yes');
        const noEnd = chain(node.no, [me], 'no');
        prev = [...new Set([...yesEnd, ...noEnd])];
      } else prev = [me];
    }
    return prev;
  };
  const ends = chain(nodes, [start]);
  const done = id();
  lines.push(`  ${done}(["Done"])`);
  for (const e of ends) lines.push(`  ${e} --> ${done}`);
  return lines.join('\n');
}

// ---- the handoff -------------------------------------------------------------------

// Every automation's HANDOFF.md has these sections (## headings, any order),
// each with something in it: saving warns about missing ones, publishing
// refuses. The names in brackets are other headings accepted for the same section.
export const HANDOFF_SECTIONS: { name: string; also: string[]; hint: string }[] = [
  { name: 'Why', also: ['purpose', 'goal', 'reason'], hint: 'the problem it solves and why the team wants it' },
  { name: 'Triggers', also: ['trigger', 'when it runs', 'enrollment'], hint: 'what starts it, the filters, and when a record runs through again' },
  { name: 'What it does', also: ['steps', 'how it works', 'flow'], hint: 'each step in order, including every branch and what each path does' },
  { name: 'Reads and writes', also: ['reads', 'writes', 'data', 'scopes'], hint: 'what it reads and changes, the scopes, connections and outside services' },
  { name: 'Edge cases', also: ['edge case', 'not handled', 'limits', 'skips'], hint: 'what it skips or does not handle, and what happens then' },
  { name: 'Change log', also: ['changelog', 'changes', 'history'], hint: 'dated lines: what changed and why' }
];

export const HANDOFF_TEMPLATE = `# <Automation name>

## Why
<The problem it solves and why the team wants it.>

## Triggers
<What starts it, with its filters, and when a record runs through again (enrollment).>

## What it does
1. <Each step in order. For each branch, what happens on each path, including the path that does nothing.>

## Reads and writes
- Reads: <objects and properties>
- Writes: <records created or changed, with which values>
- Scopes: <the scopes>
- Connections and outside services: <names, or none>

## Edge cases
- <What it skips or does not handle, and what happens then.>

## Change log
- <YYYY-MM-DD>: <what changed and why>`;

// The required sections missing from a handoff, or with nothing under them.
export function handoffGaps(handoff: string | null | undefined): string[] {
  const text = handoff ?? '';
  const sections = new Map<string, string>();
  let current: string | null = null;
  for (const line of text.split('\n')) {
    const h = /^#{2,6}\s+(.+?)\s*#*\s*$/.exec(line);
    if (h) {
      current = h[1].toLowerCase();
      sections.set(current, '');
    } else if (current) sections.set(current, sections.get(current)! + line + '\n');
  }
  return HANDOFF_SECTIONS.filter((s) => {
    const names = [s.name.toLowerCase(), ...s.also];
    const found = [...sections].find(([heading]) => names.some((n) => heading.includes(n)));
    // the template's <placeholders> and line labels ("Reads:") do not count as content
    const content = found?.[1]
      .replace(/<[^>\n]*>/g, '')
      .replace(/^\s*[-*]?\s*(?:reads|writes|scopes|connections and outside services):/gim, '')
      .replace(/[\s#*_:.,;-]/g, '') ?? '';
    return content.length < 10;
  }).map((s) => `${s.name} (${s.hint})`);
}
