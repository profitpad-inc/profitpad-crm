// Call transcripts beside the load test. http_bench.py runs this inside the pc-api container (PCRM_CALLS), with the CRM's own
// speech.ts: one call at a time, as much processor as speech.ts takes, waiting when less than 2 GB is free, as transcripts.ts does.
// Not included: fetching the recording from Twilio and saving the text on the call.
// Call lengths follow a normal curve (8 minutes, give or take 5), kept between 2 and 20; each call is a cut of STRESS_AUDIO.
// stdin: "rate N" (recorded calls an hour), "report"; it cleans up and stops when stdin closes.
import { createInterface } from 'node:readline';
import { execFileSync } from 'node:child_process';
import { readdir, readFile, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const AUDIO = process.env.STRESS_AUDIO;
const SRC = process.env.STRESS_SRC ?? 'src/calling'; // a folder in /tmp with this Mac's speech.ts and pace.ts (PCRM_CALLS_LOCAL)
const { audioInfo, listen, modelHere, engineHere, freeMemoryMb, MEMORY_NEEDED_MB } = await import(pathToFileURL(path.resolve(SRC, 'speech.ts')).href);
const { watchCpu } = await import(pathToFileURL(path.resolve(SRC, 'pace.ts')).href);
watchCpu();
const say = (o) => process.stdout.write(JSON.stringify(o) + '\n');
if (!engineHere() || !modelHere()) {
  say({ error: !engineHere() ? 'the speech program is not on this server' : 'the speech model is not on this server yet' });
  process.exit(1);
}
let rate = 0, next = Infinity, arrived = 0, done = [], failed = 0, short = 0, file = null;
const queue = [];
let took = 0, heard = 0; // seconds of work and of calls, since the start
const length = () => Math.min(20, Math.max(2, 8 + 5 * Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random()))) * 60;
const gap = () => (rate ? (-Math.log(1 - Math.random()) * 3600_000) / rate : Infinity);

async function stop() {
  // the speech program is paused half the time, so it has to be killed, not asked
  for (const pid of await readdir('/proc').catch(() => [])) {
    if (!/^\d+$/.test(pid)) continue;
    const stat = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => '');
    if (Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]) === process.pid) try { process.kill(Number(pid), 'SIGKILL'); } catch { /* gone */ }
  }
  for (const f of [AUDIO, file, file && `${file}.wav`]) if (f) await rm(f, { force: true });
  if (SRC.startsWith('/tmp/stress-src-')) await rm(SRC, { recursive: true, force: true });
  process.exit(0);
}
createInterface({ input: process.stdin }).on('line', (l) => {
  const [cmd, n] = l.trim().split(' ');
  if (cmd === 'rate') { rate = Number(n); next = Date.now() + gap(); }
  if (cmd === 'report') {
    say({ arrived, finished: done.length, failed, waiting: queue.length, short, calls: done, waiting_minutes: Math.round(queue.reduce((a, s) => a + s, 0) / 60), pace: heard ? took / heard : null });
    arrived = 0; done = []; failed = 0; short = 0;
  }
}).on('close', stop);

const info = await audioInfo(AUDIO);
say({ ready: true, call_seconds: Math.round(info.seconds), tracks: info.channels });
setInterval(() => { while (Date.now() >= next) { queue.push(length()); arrived++; next += gap(); } }, 250);
for (;;) {
  await new Promise((r) => setTimeout(r, 500));
  if (!queue.length) continue;
  const free = await freeMemoryMb();
  if (free !== null && free < MEMORY_NEEDED_MB) { short++; continue; }
  const t = Date.now();
  file = `${AUDIO}.${randomUUID()}.mp3`;
  try {
    const secs = queue[0];
    execFileSync('ffmpeg', ['-v', 'error', '-nostdin', '-t', String(secs), '-i', AUDIO, '-c', 'copy', '-y', file]);
    let words = 0;
    for (const said of await listen(file, info.channels, secs)) words += said.reduce((n, s) => n + s.text.split(/\s+/).length, 0);
    const s = (Date.now() - t) / 1000;
    took += s;
    heard += secs;
    done.push({ minutes: +(secs / 60).toFixed(1), took: Math.round(s), words });
  } catch (err) { failed++; process.stderr.write(`transcript failed: ${err.message}\n`); }
  await rm(file, { force: true });
  queue.shift();
}
