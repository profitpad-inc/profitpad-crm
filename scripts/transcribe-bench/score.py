# Word error rates of out/full_*.json against refs.json, the same text rules for
# every model: OpenAI's Whisper English normaliser (case, punctuation,
# contractions, spelling, numbers to digits), fillers removed, numbers digit by digit.
# score.py <bench dir> [--show <model> <file>]
import json, random, re, sys
from pathlib import Path

import numpy as np
from whisper_normalizer.english import EnglishTextNormalizer

D = Path(sys.argv[1])
norm = EnglishTextNormalizer()
FILL = set('uh um uhm umm er erm eh ah hm hmm mm mmm mhm mhmm uhhuh huh ohh aw hunh unhunh mkay'.split())
SAME = {'ok': 'okay', 'k': 'okay', 'alright': 'all right', 'yep': 'yeah', 'yup': 'yeah', 'ya': 'yeah', 'cause': 'because', 'checkbook': 'check book',
        'gonna': 'going to', 'wanna': 'want to', 'tryna': 'trying to', 'gotta': 'got to', 'kinda': 'kind of', 'pm': 'p m', 'am': 'am'}


def words(t):
  t = re.sub(r'(?i)\b(mm|uh|um|un)[- ]?h(mm|uh|m)\b', ' ', t)
  t = re.sub(r'(?i)\ba\.? ?m\b\.?', 'am', re.sub(r'(?i)\bp\.? ?m\b\.?', 'pm', t))
  t = re.sub(r"(?i)\bo'?clock\b", ' ', t)
  # "oh" counts only as a digit, next to another one
  num = r'(?:\d|zero|one|two|three|four|five|six|seven|eight|nine)'
  t = re.sub(rf'(?i)(?<!\w)o+h+(?!\w)(?![\s,.-]*{num})', lambda m: 'oh' if re.search(rf'(?i){num}[\s,.-]*$', t[:m.start()]) else ' ', t)
  t = re.sub(r'(?i)\bx+\b', ' zznamezz ', t)  # not understood by the transcriber
  out = []
  for w in norm(t).split():
    if w in FILL:
      continue
    if re.search(r'\d', w):
      out += re.findall(r'\d|[a-z]+', w)  # "$1,250" and "one two five zero" score alike
    else:
      out += SAME.get(w, w).split()
  return out


def once(w):  # "let us let us go" as "let us go": repeats are speech, not content
  out = []
  for x in w:
    out.append(x)
    for n in (1, 2, 3):
      if len(out) >= 2 * n and out[-n:] == out[-2 * n:-n] and not any(y.isdigit() for y in out[-n:]):
        del out[-n:]
        break
  return out


ANY = 'zznamezz'  # a name blanked in the sound: whatever is written there is not counted


def align(r, h):
  n, m = len(r), len(h)
  c = np.zeros((n + 1, m + 1), dtype=np.int32)
  c[0] = np.arange(m + 1)
  for i in range(1, n + 1):
    free = r[i - 1] == ANY
    dele = 0 if free else 1
    c[i, 0] = c[i - 1, 0] + dele
    row, up = c[i], c[i - 1]
    for j in range(1, m + 1):
      s = 0 if free or r[i - 1] == h[j - 1] else 1
      row[j] = min(up[j - 1] + s, up[j] + dele, row[j - 1] + 1)
  i, j, ops = n, m, []
  while i or j:
    free = i and r[i - 1] == ANY
    if i and j and c[i, j] == c[i - 1, j - 1] + (0 if free or r[i - 1] == h[j - 1] else 1):
      ops.append(('=' if r[i - 1] == h[j - 1] or free else 'S', r[i - 1], h[j - 1])); i -= 1; j -= 1
    elif i and c[i, j] == c[i - 1, j] + (0 if free else 1):
      ops.append(('=' if free else 'D', r[i - 1], '')); i -= 1
    else:
      ops.append(('I', '', h[j - 1])); j -= 1
  return ops[::-1]


def names(t):  # capitals inside a sentence, in references that have capitals
  t = re.sub(r'\([^)]*\)', ' ', t)
  got = re.findall(r"(?<=[a-z,] )([A-Z][a-z]{2,})", t)
  return {w.lower() for w in got} - {'yeah', 'okay', 'and', 'the', 'yes', 'you', 'that', 'like', 'but', 'what', 'right', 'just', 'sorry', 'well', 'not', 'this', 'there', 'with'}


refs = json.load(open(D / 'refs.json'))
if '--show' in sys.argv:
  k = sys.argv.index('--show')
  r = next(x for x in refs if x['name'] == sys.argv[k + 2])
  j = json.load(open(D / 'out' / f'full_{sys.argv[k + 1]}.json'))
  print(' '.join(f'{a}' if o == '=' else f'[{a or "+"}>{b or "-"}]' for o, a, b in align(words(r['ref']), words(' '.join(s[2] for s in j['files'][r['name']]['said'])))))
  raise SystemExit

SETS = ['sbc_real', 'harper', 'apptek']
HVNAMES = {'harper', 'valley'} | set('mary john linda jennifer james robert michael patricia elizabeth william barbara david richard miller garcia williams smith johnson jones brown davis rodriguez moore thomas wilson taylor'.split())
per = {}
for p in sorted((D / 'out').glob('full_*.json')):
  j = json.load(open(p))
  per[p.stem[5:]] = rows = []
  if len(j['files']) < len(refs):
    del per[p.stem[5:]]
    continue
  for r in refs:
    ref, hyp = words(r['ref']), words(' '.join(s[2] for s in j['files'][r['name']]['said']))
    ops = align(ref, hyp)
    nm = HVNAMES if r['dataset'] == 'harper' else names(r['ref']) if r['dataset'] == 'apptek' else set()
    o2 = align(once(ref), once(hyp))
    rows.append({'clean': sum(o[0] != '=' for o in o2), 'cleann': sum(w != ANY for w in once(ref)), 'set': r['dataset'], 'call': r['call'], 'n': sum(w != ANY for w in ref), **{k: sum(o[0] == k for o in ops) for k in 'SDI'},
                 'num': sum(o[1].isdigit() and len(o[1]) == 1 for o in ops), 'numok': sum(o[1].isdigit() and o[0] == '=' for o in ops),
                 'name': sum(o[1] in nm for o in ops), 'nameok': sum(o[1] in nm and o[0] == '=' for o in ops)})


def wer(rows):
  return 100 * sum(r['S'] + r['D'] + r['I'] for r in rows) / sum(r['n'] for r in rows)


base = per['v3']
calls = sorted({(r['set'], r['call']) for r in base})
print('| Model | WER all | ' + ' | '.join(SETS) + ' | repeats ignored | sub / del / ins | digits right | names right | change from v3, 95% range |')
for m, rows in sorted(per.items(), key=lambda x: wer(x[1])):
  rng, diff = random.Random(1), []
  by, bb = {c: [r for r in rows if (r['set'], r['call']) == c] for c in calls}, {c: [r for r in base if (r['set'], r['call']) == c] for c in calls}
  for _ in range(2000):  # whole calls drawn again, within each dataset
    pick = [rng.choice(g) for s in SETS for g in [[c for c in calls if c[0] == s]] for _ in g]
    diff.append(wer([r for c in pick for r in by[c]]) - wer([r for c in pick for r in bb[c]]))
  diff.sort()
  t = {k: sum(r[k] for r in rows) for k in ('n', 'S', 'D', 'I', 'num', 'numok', 'name', 'nameok')}
  print(f"| {m} | {wer(rows):.1f} | " + ' | '.join(f"{wer([r for r in rows if r['set'] == s]):.1f}" for s in SETS)
        + f" | {100 * sum(r['clean'] for r in rows) / sum(r['cleann'] for r in rows):.1f} | {100 * t['S'] / t['n']:.1f} / {100 * t['D'] / t['n']:.1f} / {100 * t['I'] / t['n']:.1f} | {t['numok']}/{t['num']} | {t['nameok']}/{t['name']} | {diff[50]:+.1f} to {diff[1949]:+.1f} |")
print('words', {s: sum(r['n'] for r in base if r['set'] == s) for s in SETS})
