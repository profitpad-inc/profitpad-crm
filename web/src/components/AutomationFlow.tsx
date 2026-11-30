import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Clock, Flag, GitBranch, Maximize2, X, Zap } from 'lucide-react';
import { useIsMobile } from '../lib/use-mobile';
import { useLockPageScroll } from '../lib/pin-editor';

// An automation's flowchart (docs/automations.md): its triggers, then the
// code's step(), delay() and branch() calls as the API parsed them (flowOf in
// api/src/automations/compile.ts). Automation flows are always a sequence with
// nested yes/no branches, so the layout is computed exactly, with no library:
// a branch puts its two paths side by side (each as wide as it needs), and both
// paths join again before whatever comes next. Boxes are positioned divs and the
// connectors an SVG layer under them (square lines with arrows), on a canvas
// that zooms like the recruiting map in the n8n tools.

export type FlowNode =
  | { kind: 'step'; name: string; line: number; end_line?: number }
  | { kind: 'delay'; name: string; line: number; end_line?: number }
  | { kind: 'branch'; name: string; line: number; end_line?: number; yes: FlowNode[]; no: FlowNode[] };

const NODE_W = 230;
const NODE_H = 52;
const V_GAP = 44;
const H_GAP = 36;
const EMPTY_W = 120;
const TRIGGER_W = 420;
const PAD = 24;
// under a decision: where its Yes/No lines turn, and the extra room before the boxes below
const BRANCH_TURN = 16;
const BRANCH_EXTRA = 24;

interface Box { key: string; kind: 'trigger' | 'step' | 'delay' | 'branch' | 'end'; name: string; lines?: string[]; line?: number; endLine?: number; x: number; y: number; w: number; h: number }
interface Edge { points: [number, number][]; label?: string }
interface Pt { x: number; y: number; label?: string }

// how wide a sequence lays out
function widthOf(seq: FlowNode[]): number {
  if (!seq.length) return EMPTY_W;
  return Math.max(...seq.map((n) => (n.kind === 'branch' ? widthOf(n.yes) + H_GAP + widthOf(n.no) : NODE_W)));
}

// square connector from a point down to the top center of a box at (tx, ty):
// down to just above it, across, then down
function connect(from: Pt, tx: number, ty: number): Edge {
  // a Yes/No line turns right under its decision, so its label has a long
  // stretch of line to sit on before the box below
  const midY = from.label ? from.y + BRANCH_TURN : ty - V_GAP / 2;
  const points: [number, number][] = from.x === tx
    ? [[from.x, from.y], [tx, ty]]
    : [[from.x, from.y], [from.x, midY], [tx, midY], [tx, ty]];
  return { points, label: from.label };
}

function layout(triggers: string[], nodes: FlowNode[]) {
  const boxes: Box[] = [];
  const edges: Edge[] = [];
  const width = Math.max(TRIGGER_W, widthOf(nodes)) + PAD * 2;
  const cx = width / 2;
  let n = 0;

  // places a sequence centered on cx from y; `ins` are the points that lead
  // into its first box. Returns the points leaving it and where the next box goes.
  const place = (seq: FlowNode[], cx: number, y: number, ins: Pt[]): { outs: Pt[]; next: number } => {
    let incoming = ins;
    for (const node of seq) {
      const key = `n${n++}`;
      boxes.push({ key, kind: node.kind, name: node.name, line: node.line, endLine: node.end_line ?? node.line, x: cx - NODE_W / 2, y, w: NODE_W, h: NODE_H });
      for (const p of incoming) edges.push(connect(p, cx, y));
      const bottom = { x: cx, y: y + NODE_H };
      if (node.kind !== 'branch') {
        incoming = [bottom];
        y += NODE_H + V_GAP;
        continue;
      }
      const wl = widthOf(node.yes);
      const wr = widthOf(node.no);
      const total = wl + H_GAP + wr;
      const lx = cx - total / 2 + wl / 2;
      const rx = cx + total / 2 - wr / 2;
      const top = y + NODE_H + V_GAP + BRANCH_EXTRA;
      const side = (path: FlowNode[], x: number, label: string) => {
        if (path.length) return place(path, x, top, [{ ...bottom, label }]);
        // nothing on this side: the line runs straight on to the join
        edges.push(connect({ ...bottom, label }, x, top));
        return { outs: [{ x, y: top }], next: top + V_GAP / 2 };
      };
      const yes = side(node.yes, lx, 'Yes');
      const no = side(node.no, rx, 'No');
      incoming = [...yes.outs, ...no.outs];
      y = Math.max(yes.next, no.next);
    }
    return { outs: incoming, next: y };
  };

  const triggerLines = triggers.length ? triggers : ['Runs when called: a view, another automation, the MCP or Run now'];
  // tall enough for each trigger's text as it wraps (about 48 characters a
  // line in the box's width), under the TRIGGER label
  const wrapped = triggerLines.reduce((sum, l) => sum + Math.max(1, Math.ceil(l.length / 48)), 0);
  const th = 34 + wrapped * 18 + (triggerLines.length - 1) * 4;
  boxes.push({ key: 'trigger', kind: 'trigger', name: '', lines: triggerLines, x: cx - TRIGGER_W / 2, y: PAD, w: TRIGGER_W, h: th });
  const end = place(nodes, cx, PAD + th + V_GAP, [{ x: cx, y: PAD + th }]);
  const endW = 96;
  boxes.push({ key: 'end', kind: 'end', name: 'Done', x: cx - endW / 2, y: end.next, w: endW, h: 36 });
  for (const p of end.outs) edges.push(connect(p, cx, end.next));
  return { boxes, edges, width, height: end.next + 36 + PAD };
}

const ICON = { trigger: Zap, step: null, delay: Clock, branch: GitBranch, end: Flag } as const;
// the - and + buttons step through these; Ctrl or Cmd + scroll (and a
// trackpad pinch, which browsers send the same way) zooms smoothly between
const ZOOMS = [0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 2];
const MIN_ZOOM = ZOOMS[0];
const MAX_ZOOM = ZOOMS[ZOOMS.length - 1];
const clampZoom = (z: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));

// onExpand: the diagram in the card, with a button in its corner that opens
// it full size (AutomationFlowModal); with expandAnywhere (phones and
// tablets) a click anywhere but the zoom buttons does too. onPick: a click on
// a box with code lines picks them
export function AutomationFlow({ triggers, nodes, onPick, onExpand, expandAnywhere = false }: { triggers: string[]; nodes: FlowNode[]; onPick?: (lines: [number, number]) => void; onExpand?: () => void; expandAnywhere?: boolean }) {
  const { boxes, edges, width, height } = useMemo(() => layout(triggers, nodes), [triggers, nodes]);
  const wrap = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  const zoomRef = useRef(1);
  // the point of the chart to keep under the pointer while zooming: chart
  // coordinates and where it was in the view
  const anchor = useRef<{ cx: number; cy: number; vx: number; vy: number } | null>(null);

  const zoomTo = (next: number, at?: { vx: number; vy: number }) => {
    const el = wrap.current;
    const z = clampZoom(next);
    if (el) {
      const vx = at?.vx ?? el.clientWidth / 2;
      const vy = at?.vy ?? el.clientHeight / 2;
      anchor.current = { cx: (el.scrollLeft + vx) / zoomRef.current, cy: (el.scrollTop + vy) / zoomRef.current, vx, vy };
    }
    zoomRef.current = z;
    setZoom(z);
  };

  // starts zoomed out just enough for the whole width to show, centered
  useLayoutEffect(() => {
    const el = wrap.current;
    const fit = Math.min(1, ((el?.clientWidth ?? width) - 8) / width);
    const z = ZOOMS.filter((x) => x <= fit).pop() ?? MIN_ZOOM;
    zoomRef.current = z;
    anchor.current = null;
    setZoom(z);
    requestAnimationFrame(() => {
      if (el) el.scrollLeft = (width * z - el.clientWidth) / 2;
    });
  }, [width]);

  // after a zoom, scroll so the anchored point is back where it was
  useLayoutEffect(() => {
    const el = wrap.current;
    const a = anchor.current;
    if (!el || !a) return;
    el.scrollLeft = a.cx * zoom - a.vx;
    el.scrollTop = a.cy * zoom - a.vy;
    anchor.current = null;
  }, [zoom]);

  // Ctrl or Cmd + scroll zooms around the pointer (a listener of our own:
  // React's wheel handler is passive and cannot stop the page zooming)
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      // a mouse wheel notch is ~100px, a pinch a few px: both feel even this way
      const factor = Math.exp(-Math.max(-100, Math.min(100, e.deltaY)) * 0.0025);
      zoomTo(zoomRef.current * factor, { vx: e.clientX - r.left, vy: e.clientY - r.top });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  // two fingers pinch-zoom around the point between them (phones and
  // tablets); one finger still scrolls the diagram as usual
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    let pinch: { dist: number; zoom: number } | null = null;
    const gap = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const onStart = (e: TouchEvent) => {
      if (e.touches.length === 2) pinch = { dist: gap(e.touches) || 1, zoom: zoomRef.current };
    };
    const onMove = (e: TouchEvent) => {
      if (!pinch || e.touches.length !== 2) return;
      e.preventDefault(); // the diagram zooms, not the page
      const r = el.getBoundingClientRect();
      const vx = (e.touches[0].clientX + e.touches[1].clientX) / 2 - r.left;
      const vy = (e.touches[0].clientY + e.touches[1].clientY) / 2 - r.top;
      zoomTo(pinch.zoom * (gap(e.touches) / pinch.dist), { vx, vy });
    };
    const onEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) pinch = null;
    };
    el.addEventListener('touchstart', onStart, { passive: true });
    el.addEventListener('touchmove', onMove, { passive: false });
    el.addEventListener('touchend', onEnd);
    el.addEventListener('touchcancel', onEnd);
    return () => {
      el.removeEventListener('touchstart', onStart);
      el.removeEventListener('touchmove', onMove);
      el.removeEventListener('touchend', onEnd);
      el.removeEventListener('touchcancel', onEnd);
    };
  }, []);

  const step = (d: 1 | -1) => {
    const z = zoomRef.current;
    const next = d > 0 ? ZOOMS.find((x) => x > z + 0.001) : [...ZOOMS].reverse().find((x) => x < z - 0.001);
    zoomTo(next ?? z);
  };
  return (
    <div className={`flow-frame${onExpand && expandAnywhere ? ' expandable' : ''}`}
      onClick={onExpand && expandAnywhere ? (e) => { if (!(e.target as HTMLElement).closest('.flow-zoom')) onExpand(); } : undefined}
      title={onExpand && expandAnywhere ? 'Open full size' : undefined}>
      {onExpand && (
        <button type="button" className="flow-expand" onClick={(e) => { e.stopPropagation(); onExpand(); }} aria-label="Open full size" title="Open full size">
          <Maximize2 size={14} />
        </button>
      )}
      <div className="flow-wrap" ref={wrap}>
        <div className="flow-stage" style={{ width: width * zoom, height: height * zoom }}>
          <div className="flow-canvas" style={{ width, height, transform: `scale(${zoom})` }}>
            <svg className="flow-lines" width={width} height={height} aria-hidden="true">
              <defs>
                <marker id="flow-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                  <path d="M 0 0 L 10 5 L 0 10 z" className="flow-arrowhead" />
                </marker>
              </defs>
              {edges.map((e, i) => (
                <polyline key={i} points={e.points.map((p) => p.join(',')).join(' ')} markerEnd="url(#flow-arrow)" />
              ))}
            </svg>
            {edges.filter((e) => e.label).map((e, i) => {
              // the label sits in the middle of the line's last stretch, down into the box below
              const [x1, y1] = e.points[e.points.length - 2];
              const [, y2] = e.points[e.points.length - 1];
              return <span key={`l${i}`} className={`flow-label ${e.label === 'Yes' ? 'yes' : 'no'}`} style={{ left: x1, top: (y1 + y2) / 2 }}>{e.label}</span>;
            })}
            {boxes.map((b) => {
              const Icon = ICON[b.kind];
              const clickable = onPick && b.line;
              return (
                <div key={b.key} className={`flow-box flow-${b.kind}${clickable ? ' clickable' : ''}`}
                  style={{ left: b.x, top: b.y, width: b.w, height: b.h }}
                  title={b.line ? (b.endLine && b.endLine !== b.line ? `Lines ${b.line} to ${b.endLine} of the code` : `Line ${b.line} of the code`) : undefined}
                  onClick={clickable ? () => onPick!([b.line!, b.endLine ?? b.line!]) : undefined}>
                  {b.kind === 'trigger' ? (
                    <>
                      <span className="flow-kind"><Zap size={12} /> {b.lines!.length > 1 ? 'Triggers' : 'Trigger'}</span>
                      {b.lines!.map((l) => <span key={l} className="flow-text">{l}</span>)}
                    </>
                  ) : (
                    <>
                      {b.kind !== 'end' && b.kind !== 'step' && <span className="flow-kind">{Icon && <Icon size={12} />} {b.kind === 'delay' ? 'Wait' : 'Decision'}</span>}
                      <span className="flow-text">{b.name}</span>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
      <div className="flow-zoom">
        <button type="button" onClick={() => step(-1)} disabled={zoom <= MIN_ZOOM + 0.001} aria-label="Zoom out">&minus;</button>
        <button type="button" onClick={() => zoomTo(1)} title="Actual size (Ctrl or Cmd + scroll zooms)">{Math.round(zoom * 100)}%</button>
        <button type="button" onClick={() => step(1)} disabled={zoom >= MAX_ZOOM - 0.001} aria-label="Zoom in">+</button>
      </div>
    </div>
  );
}

// The diagram nearly full screen. A click on a box with code closes it and
// picks those lines (the card then shows them on the Code tab); Escape, the
// close button or a click on the backdrop just closes it.
export function AutomationFlowModal({ triggers, nodes, onPick, onClose }: { triggers: string[]; nodes: FlowNode[]; onPick: (lines: [number, number]) => void; onClose: () => void }) {
  const mobile = useIsMobile();
  useLockPageScroll(mobile);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return createPortal(
    <div className="overlay flow-overlay" onMouseDown={onClose} onClick={(e) => e.stopPropagation()}>
      <div className="modal flow-modal" role="dialog" aria-modal="true" aria-label="How it works" onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <div>
            <h3>How it works</h3>
            {nodes.length > 0 && <p className="muted small">{mobile ? 'Tap' : 'Click'} a step to see its code.</p>}
          </div>
          <button className="btn small ghost icon" onClick={onClose} aria-label="Close"><X size={16} /></button>
        </div>
        <AutomationFlow triggers={triggers} nodes={nodes} onPick={(lines) => { onClose(); onPick(lines); }} />
      </div>
    </div>,
    document.body
  );
}
