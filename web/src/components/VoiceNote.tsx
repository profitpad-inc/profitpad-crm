import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Pause, Play } from 'lucide-react';
import type { Recording } from '../lib/voice-note';

// A voice note drawn as in a phone's Messages: a round play button, the shape
// of the sound and the time. And the same shape in red while recording.

const BARS = 36;
export const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s) % 60).padStart(2, '0')}`;

interface Shape { bars: number[]; seconds: number }
const shapes = new Map<string, Promise<Shape | null>>();
// How loud each part is, 0 to 1. Null when this browser cannot read the sound;
// the player may still play it.
async function readShape(sound: Promise<ArrayBuffer>): Promise<Shape | null> {
  try {
    const audio = await new OfflineAudioContext(1, 1, 22_050).decodeAudioData(await sound);
    const data = audio.getChannelData(0);
    const size = Math.max(1, Math.floor(data.length / BARS));
    const bars = Array.from({ length: BARS }, (_, i) => {
      let sum = 0;
      const end = Math.min(data.length, (i + 1) * size);
      for (let j = i * size; j < end; j++) sum += data[j]! ** 2;
      return Math.sqrt(sum / size);
    });
    const top = Math.max(...bars, 0.01);
    return { bars: bars.map((b) => b / top), seconds: audio.duration };
  } catch {
    return null;
  }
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
  const [length, setLength] = useState(0);

  useEffect(() => {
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
  }, [src, file]);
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
        onLoadedMetadata={(e) => { if (Number.isFinite(e.currentTarget.duration)) setLength(e.currentTarget.duration); }}
        onPlay={() => setOn(true)} onPause={() => setOn(false)} onEnded={() => { setOn(false); setAt(0); if (audio.current) audio.current.currentTime = 0; }} />
      <button type="button" className="voice-play" onClick={toggle} aria-label={on ? 'Pause' : 'Play'}>
        {on ? <Pause size={15} fill="currentColor" strokeWidth={0} aria-hidden /> : <Play size={15} fill="currentColor" strokeWidth={0} aria-hidden />}
      </button>
      <div className="voice-bars" role="slider" tabIndex={0} aria-label="Position" aria-valuemin={0} aria-valuemax={Math.round(seconds)} aria-valuenow={Math.round(at)} aria-valuetext={`${clock(at)} of ${clock(seconds)}`}
        onPointerDown={onPointer} onPointerMove={onPointer} onKeyDown={onKeyDown}>
        {Array.from({ length: BARS }, (_, i) => (
          <i key={i} className={at > 0 && (i + 0.5) / BARS > done ? 'ahead' : undefined} style={{ height: `${Math.max(12, (shape?.bars[i] ?? 0) * 100)}%` }} />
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
