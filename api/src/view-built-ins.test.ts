import { test } from 'node:test';
import assert from 'node:assert/strict';
import { builtInWarnings } from './view-built-ins.js';
import { readExampleFiles, VIEW_EXAMPLES } from './view-examples.js';

test('built-in warnings: hand-made tables, boards, scripted headers and row clicks that leave', () => {
  assert.equal(builtInWarnings('<table className="x"><thead/></table>').length, 1);
  assert.equal(builtInWarnings('<div onDrop={drop}><div draggable /></div>').length, 1);
  assert.equal(builtInWarnings('const { scrollTop } = useViewport(); const s = { transform: `translateY(${scrollTop}px)` }').length, 1);
  assert.equal(builtInWarnings('head.style.transform = `translateX(${-body.scrollLeft}px)`').length, 1);
  assert.equal(builtInWarnings('head.current.scrollLeft = body.current.scrollLeft').length, 1);
  assert.equal(builtInWarnings("<Table onRowClick={(r) => openRecord('deals', r.id, { as: 'page' })} />").length, 1);
});

test('built-in warnings: none for the kit, the copies, comments or no code', () => {
  assert.deepEqual(builtInWarnings(null), []);
  assert.deepEqual(builtInWarnings("<Table rows={rows} onRowClick={(r) => openRecord('deals', r.id)} />"), []);
  assert.deepEqual(builtInWarnings('// a <table> of our own\n/* <table> */\n<Kanban columns={c} />'), []);
});

test('built-in warnings: the examples made to be copied give none', async () => {
  for (const e of VIEW_EXAMPLES.filter((x) => x.dir === 'templates')) {
    const { source } = await readExampleFiles(e.key);
    assert.deepEqual(builtInWarnings(source), [], e.key);
  }
});
