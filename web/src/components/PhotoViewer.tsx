import { useEffect, useLayoutEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { isTopDialog, useFocusTrap } from '../lib/focus-trap';
import { useLockPageScroll } from '../lib/pin-editor';
import { VideoPlayer, type VideoHandle } from './VideoPlayer';
import './photo-viewer.css';

// A text's picture over the whole screen, as in Messages: it grows out of its
// bubble and goes back into it. It closes with the X, Escape, a tap beside it,
// or by dragging it up or down, when it follows the finger. Two fingers or a
// double tap zoom in. A video plays there with its own controls
// (VideoPlayer.tsx); a tap on it plays or pauses.

const OPEN_MS = 340;
const CLOSE_MS = 280;
const EASE = 'cubic-bezier(0.2, 0.85, 0.25, 1)';
const MAX_ZOOM = 5;

interface View { x: number; y: number; s: number }
const REST: View = { x: 0, y: 0, s: 1 };
const css = (v: View) => `translate(${v.x}px, ${v.y}px) scale(${v.s})`;
const WHOLE = 'inset(0px 0px round 0px)';
const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export interface ViewedVideo { width: number; height: number; poster?: string }

// thumb: the picture in its bubble. video: src is a video of this size, and thumb its bubble
export function PhotoViewer({ src, thumb, video, onClose }: { src: string; onClose: () => void } & ({ thumb: HTMLImageElement; video?: undefined } | { thumb: HTMLElement; video: ViewedVideo })) {
  const root = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  // the picture, or the box around the video and its controls
  const img = useRef<HTMLElement | null>(null);
  const player = useRef<VideoHandle>(null);
  const view = useRef<View>(REST);
  const closing = useRef(false);
  useFocusTrap(root);
  useLockPageScroll(true);

  // where the picture is in its bubble, as a movement of the big one. The
  // bubble may show only the middle of it (object-fit: cover)
  function inBubble(): { transform: string; clipPath: string } | null {
    const big = img.current;
    const area = stage.current?.getBoundingClientRect();
    if (!big || !area || !thumb.isConnected) return null;
    const t = thumb.getBoundingClientRect();
    const seen = thumb.closest('.sms-scroll')?.getBoundingClientRect();
    if (!t.width || (seen && (t.bottom < seen.top || t.top > seen.bottom)) || t.bottom < 0 || t.top > window.innerHeight) return null;
    const w = big.offsetWidth;
    const h = big.offsetHeight;
    const s = Math.max(t.width / w, t.height / h);
    const x = t.left + t.width / 2 - (area.left + area.width / 2);
    const y = t.top + t.height / 2 - (area.top + area.height / 2);
    return {
      transform: css({ x, y, s }),
      clipPath: `inset(${Math.max(0, (h - t.height / s) / 2)}px ${Math.max(0, (w - t.width / s) / 2)}px round ${parseFloat(getComputedStyle(thumb).borderTopLeftRadius) / s || 0}px)`
    };
  }

  function show(v: View, smooth = false) {
    view.current = v;
    const big = img.current;
    if (!big) return;
    big.style.transition = smooth && !calm() ? `transform 0.28s ${EASE}` : 'none';
    big.style.transform = css(v);
  }
  const dim = (opacity: number, smooth = false) => {
    if (!back.current) return;
    back.current.style.transition = smooth && !calm() ? 'opacity 0.28s' : 'none';
    back.current.style.opacity = String(opacity);
  };

  useLayoutEffect(() => {
    const from = inBubble();
    thumb.style.visibility = 'hidden';
    // still part of the click, so it may play with sound
    if (video) player.current?.play();
    if (!calm()) {
      img.current?.animate(from ? [from, { transform: css(REST), clipPath: WHOLE }] : [{ opacity: 0 }, { opacity: 1 }], { duration: OPEN_MS, easing: EASE });
      root.current?.querySelectorAll('.photo-back, .photo-close').forEach((el) => el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: OPEN_MS * 0.8, easing: 'ease-out' }));
    }
    return () => { thumb.style.visibility = ''; };
    // once, on opening
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function close() {
    if (closing.current) return;
    closing.current = true;
    const big = img.current;
    if (!big || calm()) return onClose();
    const to = inBubble();
    const now = { transform: css(view.current), clipPath: WHOLE };
    const timing = { duration: CLOSE_MS, easing: EASE, fill: 'forwards' as const };
    back.current?.animate([{ opacity: getComputedStyle(back.current).opacity }, { opacity: 0 }], timing);
    root.current?.querySelector('.photo-close')?.animate([{ opacity: 1 }, { opacity: 0 }], { ...timing, duration: 100 });
    // out of sight by now: it only fades
    big.animate(to ? [now, to] : [{ ...now, opacity: 1 }, { transform: css({ ...view.current, s: view.current.s * 0.9 }), clipPath: WHOLE, opacity: 0 }], timing)
      .finished.then(onClose, onClose);
  }
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || !isTopDialog(root.current)) return;
      e.preventDefault();
      closeRef.current();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  // ---- fingers (and the mouse) ----
  const fingers = useRef(new Map<number, { x: number; y: number }>());
  const from = useRef({ view: REST, x: 0, y: 0, apart: 0, at: 0, moved: false, dragging: false });
  const last = useRef({ y: 0, at: 0, speed: 0 });
  const tapped = useRef({ x: 0, y: 0, at: 0 });

  // from here on, movements count from where the fingers and the picture are
  function begin(at: number) {
    const [a, b] = [...fingers.current.values()];
    if (!a) return;
    from.current = {
      ...from.current, view: view.current, at,
      x: b ? (a.x + b.x) / 2 : a.x, y: b ? (a.y + b.y) / 2 : a.y, apart: b ? Math.hypot(a.x - b.x, a.y - b.y) : 0
    };
  }
  const centre = () => {
    const r = stage.current!.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  };
  // zoomed to s with the point px, py staying where it is
  function zoomed(v: View, s: number, px: number, py: number, toX = px, toY = py): View {
    const c = centre();
    return { s, x: toX - c.x - ((px - c.x - v.x) * s) / v.s, y: toY - c.y - ((py - c.y - v.y) * s) / v.s };
  }
  // a zoomed picture stays over the screen
  function settled(v: View): View {
    if (v.s <= 1.02 || !img.current || !stage.current) return REST;
    const roomX = Math.max(0, (img.current.offsetWidth * v.s - stage.current.clientWidth) / 2);
    const roomY = Math.max(0, (img.current.offsetHeight * v.s - stage.current.clientHeight) / 2);
    return { s: v.s, x: Math.max(-roomX, Math.min(roomX, v.x)), y: Math.max(-roomY, Math.min(roomY, v.y)) };
  }

  function onDown(e: ReactPointerEvent) {
    if (closing.current || (e.pointerType === 'mouse' && e.button !== 0)) return;
    if ((e.target as Element).closest('.video-bar, .video-big')) return;
    stage.current?.setPointerCapture(e.pointerId);
    if (!fingers.current.size) from.current = { ...from.current, moved: false, dragging: false };
    fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    last.current = { y: e.clientY, at: e.timeStamp, speed: 0 };
    begin(e.timeStamp);
  }
  function onMove(e: ReactPointerEvent) {
    if (closing.current || !fingers.current.has(e.pointerId)) return;
    fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const f = from.current;
    const [a, b] = [...fingers.current.values()];
    if (a && b) {
      f.moved = true;
      f.dragging = false;
      dim(1);
      const s = Math.max(0.6, Math.min(MAX_ZOOM, (f.view.s * Math.hypot(a.x - b.x, a.y - b.y)) / (f.apart || 1)));
      return show(zoomed(f.view, s, f.x, f.y, (a.x + b.x) / 2, (a.y + b.y) / 2));
    }
    const dx = e.clientX - f.x;
    const dy = e.clientY - f.y;
    if (!f.moved && Math.hypot(dx, dy) < 8) return;
    if (!f.moved) f.dragging = f.view.s <= 1 && Math.abs(dy) >= Math.abs(dx);
    f.moved = true;
    const ms = Math.max(1, e.timeStamp - last.current.at);
    last.current = { y: e.clientY, at: e.timeStamp, speed: last.current.speed * 0.5 + ((e.clientY - last.current.y) / ms) * 0.5 };
    if (f.view.s > 1) return show({ ...f.view, x: f.view.x + dx, y: f.view.y + dy });
    if (!f.dragging) return;
    const far = Math.abs(dy) / window.innerHeight;
    show({ x: dx, y: dy, s: 1 - Math.min(0.35, far * 0.7) });
    dim(1 - Math.min(0.85, far * 1.8));
  }
  function onUp(e: ReactPointerEvent) {
    if (!fingers.current.delete(e.pointerId) || closing.current) return;
    if (fingers.current.size) return begin(e.timeStamp); // one of two is still down
    const f = from.current;
    if (f.dragging) {
      const dy = e.clientY - f.y;
      const recent = e.timeStamp - last.current.at < 80 ? last.current.speed : 0;
      // a short flick may be over before its speed is read
      const speed = Math.abs(recent) > 0.3 ? recent : dy / Math.max(1, e.timeStamp - f.at);
      if (e.type === 'pointerup' && (Math.abs(dy) > 90 || (Math.abs(dy) > 20 && Math.abs(speed) > 0.3 && Math.sign(speed) === Math.sign(dy)))) return close();
      dim(1, true);
      return show(REST, true);
    }
    if (f.moved) return show(settled(view.current), true);
    if (e.type !== 'pointerup' || e.timeStamp - f.at > 350) return;
    const r = img.current!.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) return close();
    if (video) return player.current?.toggle();
    const t = tapped.current;
    if (e.timeStamp - t.at < 320 && Math.hypot(e.clientX - t.x, e.clientY - t.y) < 30) {
      tapped.current = { x: 0, y: 0, at: 0 };
      return show(view.current.s > 1 ? REST : settled(zoomed(view.current, 2.5, e.clientX, e.clientY)), true);
    }
    tapped.current = { x: e.clientX, y: e.clientY, at: e.timeStamp };
  }

  const size = video ?? { width: thumb.naturalWidth, height: thumb.naturalHeight };
  const ratio = (size.width || 1) / (size.height || 1);
  // a small picture (a GIF from a phone) grows, but not to a blur across a big screen
  // a video from a phone is tiny too, and is watched large: its long side at least 900
  const widest = Math.max(size.width * 2, video ? 900 * Math.min(1, ratio) : 360);
  const place = { aspectRatio: String(ratio), width: `min(100%, calc((100dvh - var(--photo-gap) * 2) * ${ratio}), ${widest}px)` };
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation(); // to React, this is still inside the bubble
  return createPortal(
    <div ref={root} className="photo-viewer" role="dialog" aria-modal="true" aria-label={video ? 'Video' : 'Picture'} tabIndex={-1} onClick={stop}>
      <div ref={back} className="photo-back" />
      <div ref={stage} className="photo-stage" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
        {video
          ? <div ref={(el) => { img.current = el; }} className="photo-video" style={place}><VideoPlayer src={src} poster={video.poster} label="Video in this text" handle={player} inViewer /></div>
          : <img ref={(el) => { img.current = el; }} src={src} alt="Picture in this text" draggable={false} style={place} />}
      </div>
      <button type="button" className="photo-close" onClick={close} aria-label="Close" title="Close"><X size={20} aria-hidden /></button>
    </div>,
    document.body
  );
}
