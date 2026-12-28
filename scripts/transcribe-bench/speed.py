# Speed beside the current model on a busy machine: v3, model, v3, several rounds,
# on one call with both tracks in one wav (one load a call, as the CRM does it).
# speed.py <bench dir> <vad> <current model dir> <rounds> <threads> <model>...
import json, os, runpy, statistics as st, subprocess, sys
from pathlib import Path

D, rounds, threads, models = Path(sys.argv[1]), int(sys.argv[4]), sys.argv[5], sys.argv[6:]
src = (Path(__file__).parent / 'run.py').read_text().split('path = D / ')[0].replace("'--num-threads=1'", f"'--num-threads={threads}'")
ns = {'__name__': 'x'}
argv, sys.argv = sys.argv, ['run.py', sys.argv[1], sys.argv[2], sys.argv[3], 'v3', 'x']
exec(compile(src, 'run.py', 'exec'), ns)
call = D / 'audio' / 'joined.wav'
if not call.exists():
  a = [str(D / 'audio' / f'at_en_CA_Travel_1590630_{c}.wav') for c in (1, 2)]
  subprocess.run(['ffmpeg', '-v', 'error', '-i', a[0], '-i', a[1], '-filter_complex', 'concat=n=2:v=0:a=1', '-c:a', 'pcm_s16le', str(call)], check=True)


def t(model, wav):
  ns['MODEL'] = model
  r = ns['run'](wav)
  return r['cpu'], r['wall'], r['rss'] / 1e6


rows = []
for k in range(rounds):
  for m in models:
    load = os.getloadavg()[0]
    a, x, b = t('v3', call), t(m, call), t('v3', call)
    e = t(m, D / 'audio' / 'silence.wav')
    rows.append({'model': m, 'threads': threads, 'round': k, 'loadavg': round(load, 1), 'v3': [a, b], 'm': x, 'mload': e})
    print(f"{m} t{threads} round {k} load {load:.1f}: cpu v3 {a[0]:.1f}/{b[0]:.1f} model {x[0]:.1f} faster x{(a[0] + b[0]) / 2 / x[0]:.2f} | wall v3 {a[1]:.1f}/{b[1]:.1f} model {x[1]:.1f} x{(a[1] + b[1]) / 2 / x[1]:.2f} | start {e[0]:.2f}s | {x[2]:.0f} MB", flush=True)
with open(D / 'out' / 'speed.jsonl', 'a') as f:
  for r in rows:
    f.write(json.dumps(r) + '\n')
for m in models:
  q = sorted((r['v3'][0][0] + r['v3'][1][0]) / 2 / r['m'][0] for r in rows if r['model'] == m)
  w = sorted((r['v3'][0][1] + r['v3'][1][1]) / 2 / r['m'][1] for r in rows if r['model'] == m)
  print(f'== {m} t{threads}: cpu x{st.median(q):.2f} ({q[0]:.2f} to {q[-1]:.2f}), wall x{st.median(w):.2f} ({w[0]:.2f} to {w[-1]:.2f})')
