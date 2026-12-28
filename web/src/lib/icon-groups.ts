// Which of the small icon files an icon is in, by its Lucide component name
// (ChartColumn). Used by the build that makes them (web/vite.icons.ts) and by
// lucide-icons.tsx, which loads them. 64 files are about 3 KB each.
export const ICON_GROUPS = 64;

export function iconGroup(name: string): number {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return h % ICON_GROUPS;
}
