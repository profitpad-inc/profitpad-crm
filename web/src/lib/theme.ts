// Theme colors are workspace settings (ui.settings 'theme'), applied as CSS
// variables so every component picks them up.

export const THEME_FIELDS = [
  { key: 'primary', label: 'Primary (buttons, links)' },
  { key: 'sidebar_background', label: 'Sidebar background' },
  { key: 'sidebar_text', label: 'Sidebar text' },
  { key: 'sidebar_active', label: 'Sidebar selected item' },
  { key: 'page_background', label: 'Page background' },
  { key: 'surface', label: 'Panels and table headers' },
  { key: 'text', label: 'Text' },
  { key: 'muted_text', label: 'Secondary text' },
  { key: 'border', label: 'Borders' }
] as const;

export type ThemeKey = (typeof THEME_FIELDS)[number]['key'];
export type Theme = Record<ThemeKey, string>;

export const DEFAULT_THEME: Theme = {
  primary: '#1d4ed8',
  sidebar_background: '#0f172a',
  sidebar_text: '#f1f5f9',
  sidebar_active: '#26344d',
  page_background: '#ffffff',
  surface: '#eef1f5',
  text: '#0b1220',
  muted_text: '#475467',
  border: '#cfd6df'
};

// The dark palette (ui.settings 'theme_dark'), editable in Settings > Branding like the light one.
export const DEFAULT_DARK_THEME: Theme = {
  primary: '#3b76ef',
  sidebar_background: '#0a0f1a',
  sidebar_text: '#e2e8f0',
  sidebar_active: '#1e2a40',
  page_background: '#161b26',
  surface: '#0f131c',
  text: '#e6eaf0',
  muted_text: '#9aa4b4',
  border: '#2e3646'
};

// Light or dark: each person's own choice, kept in this browser. 'system' follows the device.
// Until they choose, phones and tablets follow the device and computers use light.
export type ColorMode = 'light' | 'dark' | 'system';
export type Mode = 'light' | 'dark';
const MODE_KEY = 'pc.color_mode';
const DARK_QUERY = '(prefers-color-scheme: dark)';
const TOUCH_QUERY = '(pointer: coarse)';

export function getColorMode(): ColorMode {
  try {
    const v = localStorage.getItem(MODE_KEY);
    if (v === 'light' || v === 'dark' || v === 'system') return v;
  } catch { /* storage blocked */ }
  return window.matchMedia(TOUCH_QUERY).matches ? 'system' : 'light';
}

export function saveColorMode(mode: ColorMode): void {
  try { localStorage.setItem(MODE_KEY, mode); } catch { /* storage blocked */ }
}

export const systemPrefersDark = () => window.matchMedia(DARK_QUERY).matches;

export function onSystemModeChange(fn: (dark: boolean) => void): () => void {
  const mq = window.matchMedia(DARK_QUERY);
  const handler = (e: MediaQueryListEvent) => fn(e.matches);
  mq.addEventListener('change', handler);
  return () => mq.removeEventListener('change', handler);
}

export const resolveMode = (mode: ColorMode, systemDark = systemPrefersDark()): Mode =>
  mode === 'system' ? (systemDark ? 'dark' : 'light') : mode;

// data-mode on <html> picks the dark fallbacks and fixed colours in styles.css;
// color-scheme makes scrollbars and native controls match
export function applyMode(mode: Mode): void {
  document.documentElement.dataset.mode = mode;
  document.documentElement.style.colorScheme = mode;
}

// target: where the CSS variables go (default the whole page; an embedded
// booking page sets them on its own element so the website is not touched)
export function applyTheme(partial: Partial<Theme> | undefined, target: HTMLElement = document.documentElement, defaults: Theme = DEFAULT_THEME): Theme {
  const theme = { ...defaults, ...(partial ?? {}) };
  const root = target;
  for (const [k, v] of Object.entries(theme)) root.style.setProperty(`--${k.replace(/_/g, '-')}`, v);
  for (const [k, v] of Object.entries(derivedTokens(theme))) root.style.setProperty(k, v);
  return theme;
}

// ---- contrast ----------------------------------------------------------------------
// WCAG contrast between two #rrggbb colours (1 to 21). Text needs 4.5, the
// edge of a control (an input's border, an off switch) needs 3.

function rgb(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].replace(/./g, (c) => c + c) : m[1];
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as [number, number, number];
}

function toHex(c: number[]): string {
  return `#${c.map((x) => Math.max(0, Math.min(255, Math.round(x))).toString(16).padStart(2, '0')).join('')}`;
}

function luminance(hex: string): number {
  const c = rgb(hex);
  if (!c) return 0;
  const [r, g, b] = c.map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// t parts of b mixed into a, like color-mix(in srgb, a, b t)
export function mixHex(a: string, b: string, t: number): string {
  const x = rgb(a);
  const y = rgb(b);
  if (!x || !y) return a;
  return toHex(x.map((v, i) => v * (1 - t) + y[i] * t));
}

// The colour moved toward `toward` in small steps until it reaches `target`
// against every background (the colour itself when it already does)
export function readableOn(color: string, backgrounds: string[], target: number, toward: string): string {
  if (!rgb(color)) return color;
  for (let i = 0; i <= 50; i++) {
    const c = mixHex(color, toward, i / 50);
    if (backgrounds.every((bg) => contrastRatio(c, bg) >= target)) return c;
  }
  return toward;
}

// Colours worked out from a palette so text and controls stay readable
// whatever an admin picks (Settings > Branding). A dark palette is one whose
// page is darker than its text. web/src/styles.css has the same tokens as
// fallbacks for before the theme loads.
//   --primary: the brand colour as text and links (lightened on a dark page,
//     darkened on a light one, only as far as 4.5 to 1 needs; a passing
//     colour is left as it is, so the light defaults do not change)
//   --primary-fill: the brand colour behind white text (buttons, avatars)
//   --raised: menus, popovers and dialogs, one step lighter than a dark page
//   --control-edge: input borders and off switches, 3 to 1 on a dark page
export function derivedTokens(theme: Theme): Record<string, string> {
  const page = theme.page_background;
  const dark = luminance(page) < luminance(theme.text);
  const raised = dark ? mixHex(page, '#ffffff', 0.06) : page;
  // as text it sits on the page, on raised surfaces and on its own soft tint (badges)
  let text = theme.primary;
  if (rgb(theme.primary)) {
    const toward = dark ? '#ffffff' : '#000000';
    for (let i = 0; i <= 50; i++) {
      const c = mixHex(theme.primary, toward, i / 50);
      if ([page, raised, mixHex(page, c, 0.14)].every((bg) => contrastRatio(c, bg) >= 4.6)) {
        text = c;
        break;
      }
      text = toward;
    }
  }
  return {
    '--primary': text,
    '--primary-fill': readableOn(theme.primary, ['#ffffff'], 4.6, '#000000'),
    '--raised': raised,
    '--control-edge': dark ? readableOn(theme.border, [page, raised], 3, theme.text) : theme.border
  };
}

// The 16 colours offered for dropdown choices until an admin changes them in
// Settings > Branding (ui.settings 'dropdown_colors'). Names are shown while a
// colour is still its default.
export const DEFAULT_DROPDOWN_COLORS: { value: string; name: string }[] = [
  { value: '#ef4444', name: 'Red' },
  { value: '#f97316', name: 'Orange' },
  { value: '#f59e0b', name: 'Amber' },
  { value: '#eab308', name: 'Yellow' },
  { value: '#84cc16', name: 'Lime' },
  { value: '#22c55e', name: 'Green' },
  { value: '#10b981', name: 'Emerald' },
  { value: '#14b8a6', name: 'Teal' },
  { value: '#06b6d4', name: 'Cyan' },
  { value: '#0ea5e9', name: 'Sky' },
  { value: '#3b82f6', name: 'Blue' },
  { value: '#6366f1', name: 'Indigo' },
  { value: '#8b5cf6', name: 'Violet' },
  { value: '#d946ef', name: 'Fuchsia' },
  { value: '#ec4899', name: 'Pink' },
  { value: '#6b7280', name: 'Gray' }
];

export const defaultDropdownColors = () => DEFAULT_DROPDOWN_COLORS.map((c) => c.value);

// a colour's name when it is the default in that slot, else its hex
export const dropdownColorName = (value: string, i: number) =>
  DEFAULT_DROPDOWN_COLORS[i]?.value === value ? DEFAULT_DROPDOWN_COLORS[i].name : value;
