// The CRM mark (design/logo/crm_logo.svg): three rising columns in the
// ProfitPad mark's slant and line width. Drawn in currentColor so each place
// that shows it picks the color (sidebar text, primary on light pages).
export function LogoMark({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="-15.78 3.69 62.62 62.62" fill="none" aria-hidden="true">
      <g stroke="currentColor" strokeWidth="3.55" strokeLinejoin="miter" strokeMiterlimit="10">
        <polygon points="-10.779,54.000 -3.955,36.267 5.686,32.000 -2.779,54.000" />
        <polygon points="4.221,54.000 14.123,28.267 23.765,24.000 12.221,54.000" />
        <polygon points="19.221,54.000 32.201,20.267 41.843,16.000 27.221,54.000" />
      </g>
    </svg>
  );
}

// The workspace's own logo when an admin set one in Settings > Branding (a data URL),
// else the CRM mark. The image keeps its shape inside a size × size box.
export function BrandMark({ src, size = 24 }: { src: string | null | undefined; size?: number }) {
  if (!src) return <LogoMark size={size} />;
  return <img className="brand-logo" src={src} alt="" width={size} height={size} />;
}

// Points the browser tab icon at the workspace's logo, or back at the CRM mark
// in public/favicon.svg (the squircle home screen icon, default theme) when there
// is none. Signed in, setHomeScreenIcon replaces it with the home screen icon.
const DEFAULT_FAVICON = '/favicon.svg';
export function setFavicon(src: string | null | undefined) {
  let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!link) {
    link = document.createElement('link');
    link.rel = 'icon';
    document.head.appendChild(link);
  }
  if (src) {
    link.removeAttribute('type'); // a data URL carries its own type
    link.href = src;
  } else {
    link.type = 'image/svg+xml';
    link.href = DEFAULT_FAVICON;
  }
}

// The home screen icon (apple-touch-icon), also used, cut to a squircle, as
// the browser tab icon, in the workspace's colors at the time it is added: the
// sidebar background with the workspace's logo, or the CRM mark in the sidebar
// text colour, as the sidebar shows them. iOS copies the icon when the page is
// added, so a later theme change does not reach an icon already on a home
// screen. public/apple-touch-icon.png (the default theme)
// stays as the fallback until this has drawn.
const TOUCH_ICON_SIZE = 180;
const TOUCH_ICON_INNER = 0.66; // share of the icon the mark or logo fills
const MARK_BOX = { x: -15.78, y: 3.69, size: 62.62 }; // the LogoMark viewBox
const MARK_POLYGONS = [
  [[-10.779, 54], [-3.955, 36.267], [5.686, 32], [-2.779, 54]],
  [[4.221, 54], [14.123, 28.267], [23.765, 24], [12.221, 54]],
  [[19.221, 54], [32.201, 20.267], [41.843, 16], [27.221, 54]]
];
let touchIconRun = 0;

function drawMark(ctx: CanvasRenderingContext2D, color: string) {
  // the mark's own bounds (with half the stroke) centred in the inner area
  const xs = MARK_POLYGONS.flat().map((p) => p[0]);
  const ys = MARK_POLYGONS.flat().map((p) => p[1]);
  const half = 3.55 / 2;
  const w = Math.max(...xs) - Math.min(...xs) + 2 * half;
  const h = Math.max(...ys) - Math.min(...ys) + 2 * half;
  const scale = (TOUCH_ICON_SIZE * TOUCH_ICON_INNER) / Math.max(w, h);
  const ox = (TOUCH_ICON_SIZE - w * scale) / 2 - (Math.min(...xs) - half) * scale;
  const oy = (TOUCH_ICON_SIZE - h * scale) / 2 - (Math.min(...ys) - half) * scale;
  ctx.strokeStyle = color;
  ctx.lineWidth = 3.55 * scale;
  ctx.lineJoin = 'miter';
  ctx.miterLimit = 10;
  for (const poly of MARK_POLYGONS) {
    ctx.beginPath();
    poly.forEach(([x, y], i) => (i ? ctx.lineTo(ox + x * scale, oy + y * scale) : ctx.moveTo(ox + x * scale, oy + y * scale)));
    ctx.closePath();
    ctx.stroke();
  }
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

export async function setHomeScreenIcon(logo: string | null | undefined, background: string, color: string) {
  const run = ++touchIconRun;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = TOUCH_ICON_SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, TOUCH_ICON_SIZE, TOUCH_ICON_SIZE);
  let drawn = false;
  if (logo) {
    try {
      const img = await loadImage(logo);
      const box = TOUCH_ICON_SIZE * TOUCH_ICON_INNER;
      const scale = Math.min(box / (img.naturalWidth || box), box / (img.naturalHeight || box));
      const w = (img.naturalWidth || box) * scale;
      const h = (img.naturalHeight || box) * scale;
      ctx.drawImage(img, (TOUCH_ICON_SIZE - w) / 2, (TOUCH_ICON_SIZE - h) / 2, w, h);
      drawn = true;
    } catch {
      // a logo that will not load: the CRM mark instead
    }
  }
  if (!drawn) drawMark(ctx, color);
  if (run !== touchIconRun) return; // a newer theme or logo came in meanwhile
  let href: string;
  let tabHref: string;
  try {
    href = canvas.toDataURL('image/png');
    tabHref = squircle(canvas).toDataURL('image/png');
  } catch {
    return; // a tainted canvas keeps the icon it has
  }
  let link = document.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]');
  if (!link) {
    link = document.createElement('link');
    link.rel = 'apple-touch-icon';
    document.head.appendChild(link);
  }
  link.href = href; // square: iOS rounds it itself
  setFavicon(tabHref);
}

// The icon cut to the iOS home screen shape (a superellipse, |x|^5 + |y|^5 = 1)
// for the browser tab, the same shape as public/favicon.svg.
function squircle(src: HTMLCanvasElement): HTMLCanvasElement {
  const out = document.createElement('canvas');
  out.width = src.width;
  out.height = src.height;
  const ctx = out.getContext('2d');
  if (!ctx) return src;
  const r = src.width / 2;
  const steps = 96;
  ctx.beginPath();
  for (let i = 0; i < steps; i++) {
    const t = (2 * Math.PI * i) / steps;
    const c = Math.cos(t);
    const s = Math.sin(t);
    const x = r + r * Math.sign(c) * Math.abs(c) ** 0.4;
    const y = r + r * Math.sign(s) * Math.abs(s) ** 0.4;
    if (i) ctx.lineTo(x, y);
    else ctx.moveTo(x, y);
  }
  ctx.closePath();
  ctx.clip();
  ctx.drawImage(src, 0, 0);
  return out;
}
