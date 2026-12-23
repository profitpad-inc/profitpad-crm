import { useRef, useState } from 'react';
import { Play } from 'lucide-react';
import { Loading } from './Loading';
import { PhotoViewer, type ViewedVideo } from './PhotoViewer';

// A video in a text, as in Messages: its first picture with a play button. It
// opens over the whole screen and plays there, with the browser's controls.

// the picture on screen, so the big one is not black while it is read
function stillOf(v: HTMLVideoElement): string | undefined {
  try {
    const c = document.createElement('canvas');
    c.width = v.videoWidth;
    c.height = v.videoHeight;
    c.getContext('2d')!.drawImage(v, 0, 0);
    return c.toDataURL('image/jpeg', 0.85);
  } catch {
    return undefined;
  }
}

export function SmsVideo({ src, onLoad, onError }: { src: string; onLoad?: () => void; onError: () => void }) {
  const button = useRef<HTMLButtonElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [ratio, setRatio] = useState<number | null>(null);
  const [open, setOpen] = useState<ViewedVideo | null>(null);
  return (
    <>
      {open && button.current && <PhotoViewer src={src} thumb={button.current} video={open} onClose={() => setOpen(null)} />}
      <button ref={button} type="button" className="sms-video" aria-label="Play the video" aria-haspopup="dialog" disabled={!ratio}
        style={ratio ? { ['--ratio' as string]: ratio } : undefined}
        onClick={() => {
          const v = video.current;
          if (v?.videoWidth) setOpen({ width: v.videoWidth, height: v.videoHeight, poster: stillOf(v) });
        }}>
        {/* from just after its start: an iPhone shows no first picture otherwise */}
        <video ref={video} src={`${src}#t=0.001`} muted playsInline preload="metadata" tabIndex={-1} aria-hidden
          onLoadedMetadata={(e) => {
            const v = e.currentTarget;
            if (!v.videoWidth) return onError(); // only sound
            setRatio(v.videoWidth / v.videoHeight);
            // once the bubble has its size
            requestAnimationFrame(() => onLoad?.());
          }}
          onError={onError} />
        {ratio ? <span className="sms-video-play"><Play size={20} fill="currentColor" aria-hidden /></span> : <Loading inline />}
      </button>
    </>
  );
}
