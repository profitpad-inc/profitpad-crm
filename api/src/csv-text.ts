// Spreadsheets run a cell that starts with one of these as a formula (the
// last four are the full-width = + - @). A CSV export puts an apostrophe in
// front of such text; an import takes it off again. Text that already has
// apostrophes there gets one more, so nothing is lost on the way back.
// web/src/lib/csv-text.ts does the same for files read in the browser.
const FORMULA = /^'*[=+\-@\t\r\n\uFF1D\uFF0B\uFF0D\uFF20]/;

export const escapeFormula = (text: string): string => (FORMULA.test(text) ? `'${text}` : text);

export const unescapeFormula = (text: string): string => (text.startsWith("'") && FORMULA.test(text) ? text.slice(1) : text);
