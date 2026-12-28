# Builds the fixed test set: 16 kHz mono wavs, one per track, and refs.json.
# Phone quality: AppTek (recorded at 16 kHz) is passed through 8 kHz mu-law.
import json, random, re, subprocess, sys, wave
from pathlib import Path

D = Path(sys.argv[1])
dl, out = D / 'dl', D / 'audio'
SEED = 20261227
refs = []


def cut(src, dst, track, start, dur, phone):
  af = f'pan=mono|c0=c{track}' if track is not None else 'pan=mono|c0=0.5*c0+0.5*c1'
  tmp = out / 'tmp.wav'
  span = ['-ss', str(start), '-t', str(dur)] if dur else []
  first = ['-ar', '8000', '-c:a', 'pcm_mulaw'] if phone else ['-c:a', 'pcm_s16le']
  subprocess.run(['ffmpeg', '-v', 'error', '-y', *span, '-i', src, '-af', af, *first, tmp], check=True)
  subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', tmp, '-ar', '16000', '-c:a', 'pcm_s16le', dst], check=True)
  tmp.unlink()


def add(name, dataset, call, src, track, start, dur, phone, text):
  dst = out / f'{name}.wav'
  cut(src, dst, track, start, dur, phone)
  with wave.open(str(dst)) as w:
    secs = w.getnframes() / w.getframerate()
  refs.append({'name': name, 'dataset': dataset, 'call': call, 'seconds': round(secs, 2), 'ref': text})


# ---- Santa Barbara Corpus: real phone calls. Two 5 minute windows of each.
def clean_sbc(t):
  t = re.sub(r'\(\([^)]*\)\)', ' ', t)               # ((RING))
  t = re.sub(r'\([A-Za-z_@=%]+\)', ' ', t)              # (H) breath, (TSK)
  t = re.sub(r'<[^\sa-z]+|[^\sa-z<>]*>', ' ', t)     # <X ... X>, <@ ... @>
  t = re.sub(r'[\d\[\]=@%^]', '', t)                 # overlaps, lengthening, laughter
  t = re.sub(r"~([A-Za-z']+)", ' zznamezz ', t)      # names are blanked in the sound
  t = re.sub(r'\b[A-Z]_', ' ', t).replace('_', ' ')
  t = re.sub(r"\b[A-Za-z']+-(?=[\s,.?]|$)", ' ', t)       # cut-off words
  return re.sub(r'\s+', ' ', re.sub(r'\.\.+|--', ' ', t)).strip()


rng = random.Random(SEED)
for n in ('028', '052'):
  rows, sp = [], ''
  for l in open(dl / 'sbc' / f'SBC{n}.trn', encoding='latin1'):
    p = l.rstrip('\n').split('\t')
    if len(p) < 4:
      print('skip', n, repr(l[:80]))
      continue
    sp = p[2].strip().rstrip(':') or sp
    rows.append((float(p[0]), float(p[1]), sp, p[3]))
  end = rows[-1][1]
  for k, (lo, hi) in enumerate(((0, end / 2 - 300), (end / 2, end - 300))):
    want = rng.uniform(lo, hi)
    s = min((r[0] for r in rows), key=lambda x: abs(x - want))
    use = [r for r in rows if r[0] >= s - 0.01 and r[1] <= s + 300]
    stop = max(r[1] for r in use)
    add(f'sbc{n}_{k}', 'sbc_real', f'sbc{n}_{k}', dl / 'sbc' / f'SBC{n}.wav', 0 if n == '028' else 1, s, stop - s, False,
        clean_sbc(' '.join(r[3] for r in use)))

# ---- Harper Valley: whole calls, two tracks
for i in (dl / 'hv' / 'ids.txt').read_text().split():
  segs = json.load(open(dl / 'hv' / f'{i}.json'))
  for role, ch in (('caller', 1), ('agent', 2)):
    t = ' '.join(s['human_transcript'] for s in segs if s['channel_index'] == ch)
    t = re.sub(r'<[^>]*>|\[[^\]]*\]', ' ', t)
    add(f'hv_{i}_{role}', 'harper', i, dl / 'hv' / f'{i}.{role}.wav', 0, 0, 0, False, re.sub(r'\s+', ' ', t).strip())

# ---- AppTek: a 4 minute window of each call, two tracks
rng = random.Random(SEED)
for line in (dl / 'apptek' / 'ids.txt').read_text().splitlines():
  accent, i = line.split()
  row = next(r for r in map(json.loads, open(dl / 'apptek' / f'{accent}.jsonl')) if r['file_name'].endswith(i + '.wav'))
  test = {r['file_name'].split('/')[-1]: r['role'] for r in map(json.loads, open(dl / 'apptek' / f'{accent}.test.jsonl'))}
  segs = row['segments']
  want = rng.uniform(0, row['duration'] - 260)
  s = min((x['start'] for x in segs), key=lambda x: abs(x - want))
  use = [x for x in segs if x['start'] >= s and x['end'] <= s + 240]
  # no segment may straddle the start
  assert not [x for x in segs if x['start'] < s - 0.5 and x['end'] > s + 1.5], 'straddles'
  stop = max(x['end'] for x in use) + 0.1
  for c in (1, 2):
    role = test[f'{i}_channel{c}.wav']
    # d~ is a cut-off word
    add(f'at_{i}_{c}', 'apptek', i, dl / 'apptek' / f'{i}.{c}.wav', 0, max(0, s - 0.1), stop - s + 0.1, True,
        re.sub(r"[\w']*~", ' ', ' '.join(x['text'] for x in use if x['role'] == role)))

json.dump(refs, open(D / 'refs.json', 'w'), indent=1, ensure_ascii=False)
for d in ('sbc_real', 'harper', 'apptek'):
  r = [x for x in refs if x['dataset'] == d]
  print(d, len(r), 'tracks', round(sum(x['seconds'] for x in r) / 60, 1), 'min', sum(len(x['ref'].split()) for x in r), 'words')
