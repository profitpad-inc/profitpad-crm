# Runs one model over the test set, with the network blocked, one thread, one
# file at a time, the way api/src/calling/speech.ts runs it.
# run.py <bench dir> <vad file> <current model dir> <model> <out name> [name filter]
import json, re, subprocess, sys, time
from pathlib import Path

D, VAD, CUR = Path(sys.argv[1]), sys.argv[2], sys.argv[3]
MODEL, OUT = sys.argv[4], sys.argv[5]
FILTER = sys.argv[6] if len(sys.argv) > 6 else ''
SANDBOX = ['sandbox-exec', '-p', '(version 1)(allow default)(deny network*)']


def one(name, pattern):
  return next(str(p) for p in sorted((D / 'models' / name).rglob(pattern)) if 'test_wavs' not in str(p))


def transducer(name, enc='encoder.int8.onnx', dec='decoder.int8.onnx', join='joiner.int8.onnx', *more):
  return ['--model-type=nemo_transducer', f'--encoder={one(name, enc)}', f'--decoder={one(name, dec)}',
          f'--joiner={one(name, join)}', f'--tokens={one(name, "tokens.txt")}', *more]


def ctc(name):
  return [f'--nemo-ctc-model={one(name, "model.int8.onnx")}', f'--tokens={one(name, "tokens.txt")}']


def whisper(size):
  n = f'whisper-{size}'
  return [f'--whisper-encoder={one(n, size + "-encoder.int8.onnx")}', f'--whisper-decoder={one(n, size + "-decoder.int8.onnx")}',
          f'--tokens={one(n, size + "-tokens.txt")}', '--whisper-language=en', '--whisper-task=transcribe']


def args(model):
  if model == 'v3':
    return ['--model-type=nemo_transducer', *[f'--{k}={CUR}/{k}.int8.onnx' for k in ('encoder', 'decoder', 'joiner')], f'--tokens={CUR}/tokens.txt']
  if model == 'v2':
    return transducer('nemo-parakeet-tdt-0.6b-v2-int8')
  if model in ('redux4', 'redux2', 'redux4cfg', 'redux2cfg'):
    b = model[5]
    n = f'nemo-parakeet-tdt-0.6b-redux-int{b}'
    more = [f'--provider=cpu:{one(n, "ort.config")}'] if model.endswith('cfg') else []
    return transducer(n, f'encoder.int{b}.onnx', 'decoder.int8.onnx', 'joiner.int8.onnx', *more)
  if model == 'p110tdt':
    return transducer('nemo-parakeet_tdt_transducer_110m-en-36000-int8')
  if model == 'p110ctc':
    return ctc('nemo-parakeet_tdt_ctc_110m-en-36000-int8')
  if model == 'fcrnnt':
    return transducer('nemo-fast-conformer-transducer-en-24500-int8')
  if model == 'fcctc':
    return ctc('nemo-fast-conformer-ctc-en-24500-int8')
  if model == 'canary':
    n = 'nemo-canary-180m-flash-en-es-de-fr-int8'
    return [f'--canary-encoder={one(n, "encoder.int8.onnx")}', f'--canary-decoder={one(n, "decoder.int8.onnx")}', f'--tokens={one(n, "tokens.txt")}',
            '--canary-src-lang=en', '--canary-tgt-lang=en', '--canary-use-pnc=true']
  if model == 'moonshine':
    n = 'moonshine-base-en-quantized-2026-02-27'
    return [f'--moonshine-encoder={one(n, "encoder_model.ort")}', f'--moonshine-merged-decoder={one(n, "decoder_model_merged.ort")}', f'--tokens={one(n, "tokens.txt")}']
  if model.startswith('whisper-'):
    return whisper(model[8:])
  if model == 'vosk':
    d = next(p for p in (D / 'models' / 'vosk').iterdir() if p.is_dir())
    return [f'--kaldi-model-dir={d}']
  raise SystemExit('unknown model')


def run(wav):
  cmd = [*SANDBOX, '/usr/bin/time', '-l', str(D / 'dl/sherpa/bin/sherpa-onnx-vad-with-offline-asr'), f'--silero-vad-model={VAD}',
         '--silero-vad-threshold=0.2', '--silero-vad-min-silence-duration=0.5', '--silero-vad-max-speech-duration=20', '--num-threads=1',
         '--print-args=false', *args(MODEL), str(wav)]
  t = time.time()
  p = subprocess.run(cmd, capture_output=True, text=True, errors='replace')
  wall = time.time() - t
  if p.returncode:
    raise SystemExit(f'{MODEL} failed on {wav}:\n{p.stderr[-1500:]}')
  m = re.search(r'([\d.]+) real\s+([\d.]+) user\s+([\d.]+) sys', p.stderr)
  rss = int(re.search(r'(\d+)\s+maximum resident', p.stderr).group(1))
  foot = re.search(r'(\d+)\s+peak memory footprint', p.stderr)
  said = re.findall(r'^\s*([\d.]+) -- ([\d.]+):\s*(.*?)\s*$', p.stdout, re.M)
  return {'wall': wall, 'cpu': float(m.group(2)) + float(m.group(3)), 'rss': rss, 'foot': int(foot.group(1)) if foot else 0,
          'said': [[float(a), float(b), t] for a, b, t in said]}


silence = D / 'audio' / 'silence.wav'
if not silence.exists():
  subprocess.run(['ffmpeg', '-v', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono', '-t', '1', '-c:a', 'pcm_s16le', str(silence)], check=True)
path = D / 'out' / f'{OUT}.json'
res = json.load(open(path)) if path.exists() else {'model': MODEL, 'files': {}}  # goes on where it stopped
run(silence)  # warms the file cache
res['load'] = [run(silence) for _ in range(3)]
for r in json.load(open(D / 'refs.json')):
  if FILTER in r['name'] and r['name'] not in res['files']:
    res['files'][r['name']] = {**run(D / 'audio' / f"{r['name']}.wav"), 'seconds': r['seconds']}
    path.write_text(json.dumps(res, ensure_ascii=False))
f = res['files'].values()
load = sorted(x['cpu'] for x in res['load'])[1]
print(f"{OUT}: load {load:.2f}s cpu, {sum(x['seconds'] for x in f) / sum(x['cpu'] for x in f):.1f}x whole, "
      f"{sum(x['seconds'] for x in f) / max(0.01, sum(x['cpu'] - load for x in f)):.1f}x without load, peak {max(x['rss'] for x in f) / 1e6:.0f} MB rss")
