// What a saved view builds by hand that @pcrm/view has built in. Only told to
// the AI that saved it (draftSaved in mcp.ts), never refused: a view may keep a
// copy of a component for a change its props cannot make (views-guide.ts, ui_kit).

const COPY = 'Keep it only if the user asked for something no prop does (view_guide topic ui_kit, "Built-in components, and when to copy one").';

export function builtInWarnings(source: string | null): string[] {
  if (!source) return [];
  // comments may well name what the code does not use
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const out: string[] = [];
  // the copies from the examples (component_table, component_kanban) are the intended way
  if (/<table[\s>]/.test(code) && !/\bTableCopy\b/.test(code)) {
    out.push(`This view draws its own <table>. The built-in <Table> has the frozen header, sorting and phone cards. ${COPY}`);
  }
  if (/\bonDrop=/.test(code) && /\bdraggable\b/.test(code) && !/\bKanbanCopy\b/.test(code)) {
    out.push(`This view has its own drag and drop. For cards moving between columns the built-in <Kanban> does it, with frozen column headers and a move that goes back when it fails. ${COPY}`);
  }
  if (/\bscrollTop\b/.test(code) && /translate(Y|3d)?\(/.test(code)) {
    out.push('This view moves something with the scroll by script, which trails the scroll. <Table>, <Kanban> and <ScrollX> keep their headers in place without it.');
  }
  if (/\.scrollLeft\b/.test(code) && (/translate(X|3d)?\(/.test(code) || /\.scrollLeft\s*=[^=]*\.scrollLeft\b/.test(code))) {
    out.push('This view moves something sideways with the scroll by script, so it trails and catches up. <Table>, <Kanban> and <ScrollX> move the header and the content in one step.');
  }
  if (/onRowClick=\{[^\n]*as:\s*['"]page['"]/.test(code)) {
    out.push('A row click here leaves for the record page. The default is the side panel: openRecord(object, id) without { as: \'page\' }, unless the user asked for the page.');
  }
  return out;
}
