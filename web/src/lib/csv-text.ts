// A CSV export puts an apostrophe in front of text that a spreadsheet would
// run as a formula (api/src/csv-text.ts); reading the file takes it off.
const ESCAPED = /^'+[=+\-@\t\r\n\uFF1D\uFF0B\uFF0D\uFF20]/;

export const unescapeFormula = (text: string): string => (ESCAPED.test(text) ? text.slice(1) : text);
