// made by web/vite.icons.ts
declare module 'virtual:icon-groups' {
  import type { LucideIconData } from 'lucide-react';
  export const version: string;
  export const groups: (() => Promise<{ default: Record<string, LucideIconData> }>)[];
}
