import inter400 from '@fontsource/inter/files/inter-latin-400-normal.woff2?url';
import inter500 from '@fontsource/inter/files/inter-latin-500-normal.woff2?url';
import inter600 from '@fontsource/inter/files/inter-latin-600-normal.woff2?url';
import inter700 from '@fontsource/inter/files/inter-latin-700-normal.woff2?url';
import montserrat700 from '@fontsource/montserrat/files/montserrat-latin-700-normal.woff2?url';

// The fonts a quote or signing document may use (LOCAL_FONTS in
// api/src/templates.ts). The API sends the document with their addresses
// (https://fonts.invalid/<file>, asked for with ?fonts=link) instead of the
// files written into it; this page has the same files, for itself too.
const FONTS: Record<string, string> = {
  'inter-latin-400-normal.woff2': inter400,
  'inter-latin-500-normal.woff2': inter500,
  'inter-latin-600-normal.woff2': inter600,
  'inter-latin-700-normal.woff2': inter700,
  'montserrat-latin-700-normal.woff2': montserrat700
};

export function withFonts(html: string): string {
  return html.replace(/https:\/\/fonts\.invalid\/([a-z0-9-]+\.woff2)/g, (all, file: string) =>
    FONTS[file] ? new URL(FONTS[file], window.location.href).href : all);
}
