import { useEffect, useImperativeHandle, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent, type Ref } from 'react';
import { Maximize, Minimize, Pause, Play, Volume2, VolumeX } from 'lucide-react';
import { clock } from './VoiceNote';
import './video-player.css';

// A video with the CRM's own controls, the same in every browser: a round play
// button while it stands still, and a bar over its bottom edge that leaves
// while it plays. Over the whole screen from a text (PhotoViewer.tsx), and in
// a file's preview (FileViewer.tsx).

const HIDE_MS = 2200;
type WithNative = HTMLVideoElement & { webkitEnterFullscreen?: () => void };

export interface VideoHandle { toggle: () => void; play: () => void }

export function VideoPlayer({ src, poster, label, style, className, handle, inViewer, onSize, onError }: {
  src: string;
  poster?: string;
  label: string;
  style?: CSSProperties;
  className?: string;
  handle?: Ref<VideoHandle>;
  // the viewer around it reads taps on the picture itself (it can be dragged),
  // and the keys work without clicking into the player first
  inViewer?: boolean;
  onSize?: (width: number, height: number) => void;
  onError?: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const [on, setOn] = useState(false);
  const [at, setAt] = useState(0);
  const [length, setLength] = useState(0);
  const [muted, setMuted] = useState(false);
  const [full, setFull] = useState(false);
  const [idle, setIdle] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  // the bar is there again, and leaves after a while when it plays
  const wake = () => {
    setIdle(false);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setIdle(true), HIDE_MS);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const play = () => { void video.current?.play().catch(() => undefined); };
  const toggle = () => {
    wake();
    if (video.current?.paused) play();
    else video.current?.pause();
  };
  useImperativeHandle(handle, () => ({ toggle, play }));

  // moves smoothly while it plays
  useEffect(() => {
    if (!on) return;
    let frame = 0;
    const tick = () => {
      if (video.current) setAt(video.current.currentTime);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [on]);
  useEffect(() => {
    const change = () => setFull(!!root.current && document.fullscreenElement === root.current);
    document.addEventListener('fullscreenchange', change);
    return () => document.removeEventListener('fullscreenchange', change);
  }, []);

  function seek(to: number) {
    if (!video.current || !length) return;
    wake();
    video.current.currentTime = Math.max(0, Math.min(to, length));
    setAt(video.current.currentTime);
  }
  function onTrack(e: PointerEvent<HTMLDivElement>) {
    if (e.type === 'pointermove' && !e.currentTarget.hasPointerCapture(e.pointerId)) return;
    if (e.type === 'pointerdown') e.currentTarget.setPointerCapture(e.pointerId);
    const box = track.current!.getBoundingClientRect();
    seek(((e.clientX - box.left) / box.width) * length);
  }
  function fullScreen() {
    wake();
    if (document.fullscreenElement) void document.exitFullscreen();
    else if (root.current?.requestFullscreen) void root.current.requestFullscreen().catch(() => undefined);
    else (video.current as WithNative | null)?.webkitEnterFullscreen?.(); // an iPhone has only its own
  }

  // true: the key was for the player
  function key(k: string, onButton: boolean): boolean {
    if (k === ' ' && !onButton) toggle();
    else if (k === 'ArrowLeft') seek((video.current?.currentTime ?? 0) - 2);
    else if (k === 'ArrowRight') seek((video.current?.currentTime ?? 0) + 2);
    else return false;
    return true;
  }
  const keyRef = useRef(key);
  keyRef.current = key;
  useEffect(() => {
    if (!inViewer) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      if (keyRef.current(e.key, e.target instanceof Element && !!e.target.closest('button'))) e.preventDefault();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [inViewer]);
  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (inViewer || e.metaKey || e.ctrlKey || e.altKey) return;
    if (key(e.key, !!(e.target as Element).closest('button'))) e.preventDefault();
  };

  const done = length ? Math.min(1, at / length) : 0;
  return (
    <div ref={root} className={`video-player${on && idle ? ' idle' : ''}${on ? ' playing' : ''}${className ? ` ${className}` : ''}`} style={style} role="group" aria-label={label}
      onPointerMove={wake} onFocus={wake} onKeyDown={onKeyDown}>
      <video ref={video} src={src} poster={poster} playsInline preload="metadata" muted={muted} onError={onError} onClick={inViewer ? undefined : toggle}
        onLoadedMetadata={(e) => {
          const v = e.currentTarget;
          if (Number.isFinite(v.duration)) setLength(v.duration);
          onSize?.(v.videoWidth, v.videoHeight);
        }}
        onDurationChange={(e) => { if (Number.isFinite(e.currentTarget.duration)) setLength(e.currentTarget.duration); }}
        onPlay={() => { setOn(true); wake(); }} onPause={() => setOn(false)} onEnded={() => { setOn(false); setAt(length); }} />
      {!on && <button type="button" className="video-big" onClick={toggle} aria-label="Play"><Play size={26} fill="currentColor" strokeWidth={0} aria-hidden /></button>}
      <div className="video-bar">
        <button type="button" onClick={toggle} aria-label={on ? 'Pause' : 'Play'}>
          {on ? <Pause size={16} fill="currentColor" strokeWidth={0} aria-hidden /> : <Play size={16} fill="currentColor" strokeWidth={0} aria-hidden />}
        </button>
        <span className="video-time">{clock(at)}</span>
        <div className="video-track" role="slider" tabIndex={0} aria-label="Position" aria-valuemin={0} aria-valuemax={Math.round(length)} aria-valuenow={Math.round(at)} aria-valuetext={`${clock(at)} of ${clock(length)}`}
          onPointerDown={onTrack} onPointerMove={onTrack}>
          <div ref={track} className="video-line" style={{ ['--done' as string]: `${done * 100}%` }} />
        </div>
        <span className="video-time">{clock(length)}</span>
        <button type="button" onClick={() => { wake(); setMuted(!muted); }} aria-label={muted ? 'Turn the sound on' : 'Mute'}>
          {muted ? <VolumeX size={16} aria-hidden /> : <Volume2 size={16} aria-hidden />}
        </button>
        <button type="button" onClick={fullScreen} aria-label={full ? 'Leave full screen' : 'Full screen'}>
          {full ? <Minimize size={15} aria-hidden /> : <Maximize size={15} aria-hidden />}
        </button>
      </div>
    </div>
  );
}
