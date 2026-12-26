import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Pause, Play } from 'lucide-react';
import type { Recording } from '../lib/voice-note';

// A voice note drawn as in a phone's Messages: a round play button, the shape
// of the sound and the time. And the same shape in red while recording.

// The sound is read in this many parts, and drawn in as many bars as there is
// room for: one every few pixels, in a bubble or across the message box.
const PARTS = 480;
const EVERY_PX = 5;
// The shape needs the whole sound decoded in memory, and a small file can hold
// hours of it: a longer sound plays without its shape.
const SHAPE_SECONDS = 30 * 60;
export const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s) % 60).padStart(2, '0')}`;

// parts: the power of each part of the sound
interface Shape { parts: number[]; seconds: number }
const shapes = new Map<string, Promise<Shape | null>>();
// How loud each part is. Null when this browser cannot read the sound;
// the player may still play it.
async function readShape(sound: Promise<ArrayBuffer>): Promise<Shape | null> {
  try {
    const audio = await new OfflineAudioContext(1, 1, 22_050).decodeAudioData(await sound);
    const data = audio.getChannelData(0);
    const parts = Array.from({ length: PARTS }, (_, i) => {
      const from = Math.floor((i * data.length) / PARTS);
      const till = Math.max(from + 1, Math.floor(((i + 1) * data.length) / PARTS));
      let sum = 0;
      for (let j = from; j < till; j++) sum += (data[j] ?? 0) ** 2;
      return sum / (till - from);
    });
    return { parts, seconds: audio.duration };
  } catch {
    return null;
  }
}

// The parts as n bars, the loudest at 1
function barsOf(parts: number[], n: number): number[] {
  const bars = Array.from({ length: n }, (_, i) => {
    const some = parts.slice(Math.floor((i * PARTS) / n), Math.max(Math.floor((i * PARTS) / n) + 1, Math.floor(((i + 1) * PARTS) / n)));
    return Math.sqrt(some.reduce((a, b) => a + b, 0) / some.length);
  });
  const top = Math.max(...bars, 0.01);
  return bars.map((b) => b / top);
}

// one plays at a time
let playing: HTMLAudioElement | null = null;

export function VoiceNote({ src, file, label, className, onError }: {
  src: string;
  // the sound itself, when it is not on the server yet
  file?: File;
  label: string;
  className?: string;
  onError?: () => void;
}) {
  const audio = useRef<HTMLAudioElement>(null);
  const [shape, setShape] = useState<Shape | null>(null);
  const [on, setOn] = useState(false);
  const [at, setAt] = useState(0);
  // how long the player says this sound is; Infinity: it cannot tell
  const [known, setKnown] = useState<{ src: string; seconds: number } | null>(null);
  const told = known?.src === src ? known.seconds : 0;
  const length = Number.isFinite(told) ? told : 0;
  const wave = useRef<HTMLDivElement>(null);
  const [count, setCount] = useState(0);
  useLayoutEffect(() => {
    const el = wave.current;
    if (!el) return;
    const fit = () => setCount(Math.max(8, Math.min(PARTS, Math.floor(el.clientWidth / EVERY_PX))));
    fit();
    const o = new ResizeObserver(fit);
    o.observe(el);
    return () => o.disconnect();
  }, []);
  const bars = useMemo(() => (shape ? barsOf(shape.parts, count) : Array<number>(count).fill(0)), [shape, count]);

  // the user's own recording is drawn at once, anything else when its length is known
  const drawn = Boolean(file) || (told > 0 && told <= SHAPE_SECONDS);
  useEffect(() => {
    if (!drawn) return;
    let live = true;
    let found = shapes.get(src);
    if (!found) {
      found = readShape(file ? file.arrayBuffer() : fetch(src, { credentials: 'include' }).then((r) => {
        if (!r.ok) throw new Error(String(r.status));
        return r.arrayBuffer();
      }));
      if (!file) shapes.set(src, found);
    }
    void found.then((s) => {
      if (!s && !file) shapes.delete(src); // asked again next time
      if (live && s) setShape(s);
    });
    return () => { live = false; };
  }, [src, file, drawn]);
  // moves smoothly while it plays
  useEffect(() => {
    if (!on) return;
    let frame = 0;
    const tick = () => {
      if (audio.current) setAt(audio.current.currentTime);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [on]);
  useEffect(() => () => { if (playing && playing === audio.current) playing = null; }, []);

  const seconds = shape?.seconds || length;
  function toggle() {
    const el = audio.current;
    if (!el) return;
    if (!el.paused) return el.pause();
    if (playing && playing !== el) playing.pause();
    playing = el;
    void el.play().catch((err: Error) => { if (err.name !== 'AbortError') onError?.(); });
  }
  function seek(to: number) {
    if (!audio.current || !seconds) return;
    audio.current.currentTime = Math.max(0, Math.min(to, seconds - 0.05));
    setAt(audio.current.currentTime);
  }
  function onPointer(e: PointerEvent<HTMLDivElement>) {
    if (e.type === 'pointermove' && !e.currentTarget.hasPointerCapture(e.pointerId)) return;
    if (e.type === 'pointerdown') e.currentTarget.setPointerCapture(e.pointerId);
    const box = e.currentTarget.getBoundingClientRect();
    seek(((e.clientX - box.left) / box.width) * seconds);
  }
  function onKeyDown(e: KeyboardEvent) {
    const step = { ArrowLeft: -2, ArrowDown: -2, ArrowRight: 2, ArrowUp: 2 }[e.key];
    if (!step) return;
    e.preventDefault();
    e.stopPropagation();
    seek(at + step);
  }

  const done = seconds ? at / seconds : 0;
  return (
    <div className={`voice-note${className ? ` ${className}` : ''}`} role="group" aria-label={label}>
      <audio ref={audio} src={src} preload="metadata" onError={onError}
        onLoadedMetadata={(e) => setKnown({ src, seconds: e.currentTarget.duration })}
        onPlay={() => setOn(true)} onPause={() => setOn(false)} onEnded={() => { setOn(false); setAt(0); if (audio.current) audio.current.currentTime = 0; }} />
      <button type="button" className="voice-play" onClick={toggle} aria-label={on ? 'Pause' : 'Play'}>
        {on ? <Pause size={15} fill="currentColor" strokeWidth={0} aria-hidden /> : <Play size={15} fill="currentColor" strokeWidth={0} aria-hidden />}
      </button>
      <div ref={wave} className="voice-bars" role="slider" tabIndex={0} aria-label="Position" aria-valuemin={0} aria-valuemax={Math.round(seconds)} aria-valuenow={Math.round(at)} aria-valuetext={`${clock(at)} of ${clock(seconds)}`}
        onPointerDown={onPointer} onPointerMove={onPointer} onKeyDown={onKeyDown}>
        {bars.map((b, i) => (
          <i key={i} className={at > 0 && (i + 0.5) / count > done ? 'ahead' : undefined} style={{ height: `${Math.max(12, b * 100)}%` }} />
        ))}
      </div>
      <span className="voice-time">{clock(at > 0 ? at : Math.round(seconds))}</span>
    </div>
  );
}

// The sound coming in, newest on the right. Older bars leave on the left.
const KEEP = 160;
export function RecordingWave({ recorder }: { recorder: { current: Recording | null } }) {
  const [levels, setLevels] = useState<number[]>(() => Array<number>(KEEP).fill(0));
  useEffect(() => {
    const t = setInterval(() => {
      const level = recorder.current?.level() ?? 0;
      setLevels((l) => [...l.slice(1), level]);
    }, 90);
    return () => clearInterval(t);
  }, [recorder]);
  return (
    <span className="voice-bars recording" aria-hidden>
      {levels.map((v, i) => <i key={i} style={{ height: `${Math.max(12, v * 100)}%` }} />)}
    </span>
  );
}
