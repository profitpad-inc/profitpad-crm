import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Select } from './Select';
import { Loading } from './Loading';

// A landing page drawn at a device's size, like Chrome DevTools' device
// toolbar: pick a device, rotate it, and the frame scales down to fit the
// space (the page itself still lays out at the device's real width).

// a tilted phone between two turning arrows, drawn like lucide's icons
// (24 grid, 2px round strokes, currentColor) so it sits with the others
function RotatePhoneIcon({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="9" y="6.5" width="6" height="11" rx="1.5" transform="rotate(-35 12 12)" />
      <path d="M4.4 5.5A10 10 0 0 1 19.6 5.5" />
      <path d="M19.6 2.5v3h-3" />
      <path d="M19.6 18.5A10 10 0 0 1 4.4 18.5" />
      <path d="M4.4 21.5v-3h3" />
    </svg>
  );
}

interface Device { name: string; w: number; h: number }

// device names and sizes as in Chrome DevTools' device list
const DEVICES: Device[] = [
  // not in Chrome's current list: the 320px-wide phones (iPhone 5, first iPhone SE)
  { name: 'iPhone 5/SE', w: 320, h: 568 },
  { name: 'iPhone SE', w: 375, h: 667 },
  { name: 'iPhone XR', w: 414, h: 896 },
  { name: 'iPhone 12 Pro', w: 390, h: 844 },
  { name: 'iPhone 14 Pro Max', w: 430, h: 932 },
  { name: 'iPhone 16', w: 393, h: 852 },
  { name: 'Pixel 7', w: 412, h: 915 },
  { name: 'Samsung Galaxy S8+', w: 360, h: 740 },
  { name: 'Samsung Galaxy S20 Ultra', w: 412, h: 915 },
  { name: 'Samsung Galaxy A51/71', w: 412, h: 914 },
  { name: 'Samsung Galaxy A55', w: 360, h: 800 },
  { name: 'Galaxy Z Fold 5', w: 344, h: 882 },
  { name: 'Surface Duo', w: 540, h: 720 },
  { name: 'iPad Mini', w: 768, h: 1024 },
  { name: 'iPad Air', w: 820, h: 1180 },
  { name: 'iPad Pro', w: 1024, h: 1366 },
  { name: 'iPad Pro 13', w: 1032, h: 1376 },
  { name: 'Surface Pro 7', w: 912, h: 1368 },
  { name: 'Asus Zenbook Fold', w: 853, h: 1280 },
  { name: 'Nest Hub', w: 1024, h: 600 },
  { name: 'Nest Hub Max', w: 1280, h: 800 },
];

const DEVICE_KEY = 'pcrm.landingDevice';
const DEFAULT_DEVICE = 'iPhone 16';

function readDevice(): { name: string; landscape: boolean } {
  try {
    const saved = JSON.parse(localStorage.getItem(DEVICE_KEY) ?? 'null') as { name?: string; landscape?: boolean } | null;
    if (saved?.name && DEVICES.some((d) => d.name === saved.name)) return { name: saved.name, landscape: !!saved.landscape };
  } catch {
    // per-viewer convenience only
  }
  return { name: DEFAULT_DEVICE, landscape: false };
}

export function DevicePreview({ src, title }: { src: string; title: string }) {
  const [choice, setChoice] = useState(readDevice);
  const stageRef = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState<{ w: number; h: number } | null>(null);
  // the spinner shows over the frame until the page in it has loaded, again
  // whenever the address changes
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(DEVICE_KEY, JSON.stringify(choice));
    } catch {
      // per-viewer convenience only
    }
  }, [choice]);

  // the space the frame may take, kept current as the column resizes
  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => setRoom({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const device = DEVICES.find((d) => d.name === choice.name) ?? DEVICES[0];
  const w = choice.landscape ? device.h : device.w;
  const h = choice.landscape ? device.w : device.h;
  const scale = room ? Math.min(1, room.w / w, room.h / h) : 1;

  return (
    <div className="device-preview">
      <div className="device-toolbar">
        <Select value={device.name} aria-label="Device" className="device-select"
          options={DEVICES.map((d) => ({ value: d.name, label: d.name, hint: `${d.w} × ${d.h}` }))}
          onChange={(name) => setChoice((c) => ({ ...c, name }))} />
        <div className="device-readout">
          <span className="muted small device-size">{w} × {h}</span>
          {scale < 1 && <span className="muted small">{Math.floor(scale * 100)}%</span>}
          <button className="icon-btn" title={choice.landscape ? 'Rotate to portrait' : 'Rotate to landscape'}
          aria-label="Rotate" onClick={() => setChoice((c) => ({ ...c, landscape: !c.landscape }))}>
            <RotatePhoneIcon />
          </button>
        </div>
      </div>
      <div ref={stageRef} className="device-stage">
        {room && (
          <div className="device-frame" style={{ width: w * scale, height: h * scale }}>
            <iframe className="landing-preview" title={title} src={src} onLoad={() => setLoadedSrc(src)}
              style={{ width: w, height: h, transform: `scale(${scale})` }} />
            {loadedSrc !== src && <Loading className="device-loading" label="Loading the page…" />}
          </div>
        )}
      </div>
    </div>
  );
}
