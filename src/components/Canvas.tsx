import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Circuit, Element, ElementType, Pt } from '../model/types';
import { key, onSegmentInterior, pinsOf, type Netlist } from '../model/netlist';
import { newId } from '../model/examples';
import type { MeshOverlay } from '../solver/types';
import { ElementShape, G } from './symbols';

export type Tool = 'select' | 'box' | 'pan' | 'delete' | ElementType;

/** Tools placed with two clicks (one per terminal). */
export const TWO_CLICK: Tool[] = ['W', 'R', 'C', 'L', 'V', 'I', 'E', 'G', 'H', 'F', 'D', 'SW', 'SC', 'OC'];
/** Tools placed with one click. */
export const ONE_CLICK: Tool[] = ['GND', 'OA', 'XF'];
/** Sources: the second click is the + terminal / arrow head. */
const SECOND_IS_A: Tool[] = ['V', 'I', 'E', 'G', 'H', 'F'];

/** Pins of a one-click part placed at p. */
export function footprint(t: 'OA' | 'XF', p: Pt): Partial<Element> {
  if (t === 'OA') return { a: { x: p.x, y: p.y - 1 }, b: { x: p.x, y: p.y + 1 }, c: { x: p.x + 4, y: p.y } };
  return { a: p, b: { x: p.x, y: p.y + 3 }, c: { x: p.x + 3, y: p.y }, d: { x: p.x + 3, y: p.y + 3 } };
}

interface Props {
  circuit: Circuit;
  onChange: (c: Circuit, commit: boolean) => void;
  tool: Tool;
  setTool: (t: Tool) => void;
  selectedId: string | null;
  setSelected: (id: string | null) => void;
  netlist: Netlist;
  highlight: Set<string>;
  meshes?: MeshOverlay[];
  showNodes: boolean;
  fitSignal: number;
  marks?: { at: Pt; label: string }[];
  /** parts picked with the box-select tool */
  multi: string[];
  setMulti: (ids: string[]) => void;
  onDeleteMany: (ids: string[]) => void;
  /** rename a part; returns an error message or null */
  onRename: (id: string, label: string) => string | null;
}

type Drag =
  | { kind: 'pan'; sx: number; sy: number; vx: number; vy: number }
  | { kind: 'box'; from: { x: number; y: number }; to: { x: number; y: number }; add: boolean }
  | { kind: 'moveMany'; start: Pt; origs: Element[]; moved: boolean }
  | { kind: 'move'; id: string; start: Pt; orig: Element; moved: boolean }
  | { kind: 'end'; id: string; which: 'a' | 'b'; moved: boolean };

export const DEFAULTS: Partial<Record<ElementType, number>> = { R: 10, C: 100e-6, L: 0.1, V: 10, I: 1, E: 2, G: 0.5, H: 2, F: 2, D: 0, SW: 0, SC: 0, OC: 0, OA: 0, XF: 2 };
const PREFIX: Partial<Record<ElementType, string>> = { R: 'R', C: 'C', L: 'L', V: 'Vs', I: 'Is', E: 'E', G: 'G', H: 'H', F: 'F', D: 'D', SW: 'S', SC: 'SC', OC: 'X', OA: 'U', XF: 'T' };

export function nextLabel(circuit: Circuit, t: ElementType): string {
  const used = new Set(circuit.elements.map((e) => e.label));
  for (let i = 1; ; i++) if (!used.has(`${PREFIX[t]}${i}`)) return `${PREFIX[t]}${i}`;
}

export function Canvas(p: Props) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [view, setView] = useState({ x: 40, y: 40, s: 1 });
  const [hover, setHover] = useState<Pt | null>(null);
  const [start, setStart] = useState<Pt | null>(null);
  const drag = useRef<Drag | null>(null);
  const [boxRect, setBoxRect] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [panning, setPanning] = useState(false);
  const [rename, setRename] = useState<{ id: string; text: string; x: number; y: number; err?: string } | null>(null);
  const spaceDown = useRef(false);
  /** part under the last pointer-down (pointer capture hides it from the dblclick event) */
  const lastDownId = useRef<string | null>(null);
  const els = p.circuit.elements;

  // hold Space to pan with any tool
  useEffect(() => {
    const isField = (t: EventTarget | null) => {
      const tag = (t as HTMLElement | null)?.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    };
    const kd = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !isField(e.target)) {
        spaceDown.current = true;
        setPanning(true);
        e.preventDefault();
      }
    };
    const ku = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        spaceDown.current = false;
        setPanning(false);
      }
    };
    window.addEventListener('keydown', kd);
    window.addEventListener('keyup', ku);
    return () => {
      window.removeEventListener('keydown', kd);
      window.removeEventListener('keyup', ku);
    };
  }, []);

  /** parts whose centre lies inside a world-space rectangle (forgiving: no need to enclose the whole part) */
  const inRect = (r: { x0: number; y0: number; x1: number; y1: number }) => {
    const xa = Math.min(r.x0, r.x1) / G, xb = Math.max(r.x0, r.x1) / G, ya = Math.min(r.y0, r.y1) / G, yb = Math.max(r.y0, r.y1) / G;
    return els
      .filter((e) => {
        const ps = pinsOf(e);
        const cx = (Math.min(...ps.map((q) => q.x)) + Math.max(...ps.map((q) => q.x))) / 2;
        const cy = (Math.min(...ps.map((q) => q.y)) + Math.max(...ps.map((q) => q.y))) / 2;
        return cx >= xa && cx <= xb && cy >= ya && cy <= yb;
      })
      .map((e) => e.id);
  };

  // reset pending placement when tool changes
  useEffect(() => setStart(null), [p.tool]);

  const fit = useCallback(() => {
    const svg = svgRef.current;
    if (!svg || !els.length) return;
    const xs = els.flatMap((e) => pinsOf(e).map((p) => p.x)), ys = els.flatMap((e) => pinsOf(e).map((p) => p.y));
    const minX = Math.min(...xs) * G - 70, maxX = Math.max(...xs) * G + 110;
    const minY = Math.min(...ys) * G - 70, maxY = Math.max(...ys) * G + 70;
    const { width, height } = svg.getBoundingClientRect();
    const s = Math.max(0.4, Math.min(1.6, Math.min(width / (maxX - minX), height / (maxY - minY))));
    setView({ s, x: (width - (maxX - minX) * s) / 2 - minX * s, y: (height - (maxY - minY) * s) / 2 - minY * s });
  }, [els]);
  useEffect(() => {
    fit();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.fitSignal]);

  const toWorld = (cx: number, cy: number) => {
    const r = svgRef.current!.getBoundingClientRect();
    return { x: (cx - r.left - view.x) / view.s, y: (cy - r.top - view.y) / view.s };
  };
  const snap = (w: { x: number; y: number }): Pt => ({ x: Math.round(w.x / G), y: Math.round(w.y / G) });

  const update = (id: string, f: (e: Element) => Element, commit: boolean) =>
    p.onChange({ elements: els.map((e) => (e.id === id ? f(e) : e)) }, commit);

  const firstR = () => els.find((e) => e.type === 'R')?.id;
  const make = (t: ElementType, a: Pt, b: Pt, extra: Partial<Element> = {}): Element => {
    const e: Element = { id: newId(), type: t, label: t === 'W' || t === 'GND' ? '' : nextLabel(p.circuit, t), value: DEFAULTS[t] ?? 0, a, b, ...extra };
    if (t === 'E' || t === 'G' || t === 'H' || t === 'F') e.ctrl = firstR();
    if (t === 'SW') e.closed = true;
    if (t === 'XF') e.xmode = 'ideal';
    return e;
  };

  const place = (pt: Pt) => {
    if (p.tool === 'GND') {
      p.onChange({ elements: [...els, make('GND', pt, pt)] }, true);
      return;
    }
    if (p.tool === 'OA' || p.tool === 'XF') {
      const f = footprint(p.tool, pt);
      const e = make(p.tool, f.a!, f.b!, f);
      p.onChange({ elements: [...els, e] }, true);
      p.setSelected(e.id);
      return;
    }
    if (!TWO_CLICK.includes(p.tool)) return;
    if (!start) {
      setStart(pt);
      return;
    }
    if (start.x === pt.x && start.y === pt.y) {
      setStart(null);
      return;
    }
    const t = p.tool as ElementType;
    // for sources drawn bottom->top, keep the + / arrow head at the point clicked second (top)
    const e = SECOND_IS_A.includes(t) ? make(t, pt, start) : make(t, start, pt);
    p.onChange({ elements: [...els, e] }, true);
    if (t === 'W') setStart(pt);
    else {
      setStart(null);
      p.setSelected(e.id);
    }
  };

  const startPan = (ev: React.PointerEvent) => {
    drag.current = { kind: 'pan', sx: ev.clientX, sy: ev.clientY, vx: view.x, vy: view.y };
    setPanning(true);
  };
  const startBox = (w: { x: number; y: number }, add: boolean) => {
    drag.current = { kind: 'box', from: w, to: w, add };
    setBoxRect({ x0: w.x, y0: w.y, x1: w.x, y1: w.y });
  };

  const onDown = (ev: React.PointerEvent) => {
    if (ev.button === 2) return;
    if (rename) commitRename();
    const w = toWorld(ev.clientX, ev.clientY);
    const target = ev.target as SVGElement;
    const elId = target.closest('[data-id]')?.getAttribute('data-id');
    const handle = target.getAttribute('data-handle') as 'a' | 'b' | null;
    lastDownId.current = elId ?? null;
    (ev.currentTarget as SVGSVGElement).setPointerCapture(ev.pointerId);
    // middle button, Space + drag, or the Pan tool: move the view
    if (ev.button === 1 || spaceDown.current || p.tool === 'pan') {
      ev.preventDefault();
      startPan(ev);
      return;
    }
    if (target.closest('[data-action="delete-multi"]')) {
      p.onDeleteMany(p.multi);
      return;
    }
    if (p.tool === 'box' || (p.tool === 'select' && p.multi.length > 0 && elId && p.multi.includes(elId))) {
      if (elId) {
        const ids = p.multi.includes(elId) ? p.multi : ev.shiftKey ? [...p.multi, elId] : [elId];
        p.setMulti(ids);
        drag.current = { kind: 'moveMany', start: snap(w), origs: els.filter((e) => ids.includes(e.id)), moved: false };
        return;
      }
      startBox(w, ev.shiftKey);
      return;
    }
    if (p.tool === 'select' && ev.shiftKey && !elId) {
      startBox(w, true);
      return;
    }
    if (p.multi.length) p.setMulti([]);
    if (p.tool === 'select') {
      if (handle && p.selectedId) {
        drag.current = { kind: 'end', id: p.selectedId, which: handle, moved: false };
        return;
      }
      if (elId) {
        const e = els.find((x) => x.id === elId)!;
        p.setSelected(elId);
        drag.current = { kind: 'move', id: elId, start: snap(w), orig: e, moved: false };
        return;
      }
      p.setSelected(null);
      startPan(ev);
      return;
    }
    if (p.tool === 'delete') {
      if (elId) {
        p.onChange({ elements: els.filter((e) => e.id !== elId) }, true);
        if (p.selectedId === elId) p.setSelected(null);
      }
      return;
    }
    place(snap(w));
  };

  const onMove = (ev: React.PointerEvent) => {
    const w = toWorld(ev.clientX, ev.clientY);
    const pt = snap(w);
    setHover(pt);
    const d = drag.current;
    if (!d) return;
    if (d.kind === 'pan') setView((v) => ({ ...v, x: d.vx + ev.clientX - d.sx, y: d.vy + ev.clientY - d.sy }));
    else if (d.kind === 'box') {
      d.to = w;
      setBoxRect({ x0: d.from.x, y0: d.from.y, x1: w.x, y1: w.y });
    } else if (d.kind === 'moveMany') {
      const dx = pt.x - d.start.x, dy = pt.y - d.start.y;
      if (!dx && !dy && !d.moved) return;
      d.moved = true;
      const sh = (q?: Pt) => (q ? { x: q.x + dx, y: q.y + dy } : undefined);
      const byId = new Map(d.origs.map((o) => [o.id, o]));
      p.onChange(
        {
          elements: els.map((e) => {
            const o = byId.get(e.id);
            return o ? { ...e, a: sh(o.a)!, b: sh(o.b)!, ...(o.c ? { c: sh(o.c) } : {}), ...(o.d ? { d: sh(o.d) } : {}) } : e;
          }),
        },
        false,
      );
    } else if (d.kind === 'move') {
      const dx = pt.x - d.start.x, dy = pt.y - d.start.y;
      if (!dx && !dy && !d.moved) return;
      d.moved = true;
      const sh = (q?: Pt) => (q ? { x: q.x + dx, y: q.y + dy } : undefined);
      const o = d.orig;
      update(d.id, (e) => ({ ...e, a: sh(o.a)!, b: sh(o.b)!, ...(o.c ? { c: sh(o.c) } : {}), ...(o.d ? { d: sh(o.d) } : {}) }), false);
    } else if (d.kind === 'end') {
      d.moved = true;
      update(d.id, (e) => ({ ...e, [d.which]: pt }), false);
    }
  };

  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    if (d?.kind === 'pan') setPanning(spaceDown.current);
    if (d?.kind === 'box') {
      setBoxRect(null);
      const r = { x0: d.from.x, y0: d.from.y, x1: d.to.x, y1: d.to.y };
      const tiny = Math.abs(r.x1 - r.x0) * view.s < 4 && Math.abs(r.y1 - r.y0) * view.s < 4;
      const ids = tiny ? [] : inRect(r);
      p.setMulti(d.add ? [...new Set([...p.multi, ...ids])] : ids);
      if (ids.length) p.setSelected(null);
      return;
    }
    if (d && (d.kind === 'move' || d.kind === 'end' || d.kind === 'moveMany') && d.moved) p.onChange(p.circuit, true);
  };

  // ---- rename a part right on the canvas (double-click it)
  const openRename = (id: string) => {
    const e = els.find((x) => x.id === id);
    if (!e || e.type === 'W' || e.type === 'GND') return;
    const ps = pinsOf(e);
    const cx = (Math.min(...ps.map((q) => q.x)) + Math.max(...ps.map((q) => q.x))) / 2;
    const cy = Math.min(...ps.map((q) => q.y));
    setRename({ id, text: e.label, x: cx * G * view.s + view.x, y: cy * G * view.s + view.y });
  };
  const commitRename = () => {
    if (!rename) return;
    const e = els.find((x) => x.id === rename.id);
    if (!e || rename.text.trim() === e.label) {
      setRename(null);
      return;
    }
    const err = p.onRename(rename.id, rename.text);
    if (err) setRename({ ...rename, err });
    else setRename(null);
  };

  const onWheel = (ev: React.WheelEvent) => {
    const r = svgRef.current!.getBoundingClientRect();
    const mx = ev.clientX - r.left, my = ev.clientY - r.top;
    const k = Math.exp(-ev.deltaY * 0.0015);
    setView((v) => {
      const s = Math.max(0.3, Math.min(3, v.s * k));
      const f = s / v.s;
      return { s, x: mx - (mx - v.x) * f, y: my - (my - v.y) * f };
    });
  };

  // junction dots and open ends
  const { dots, open } = useMemo(() => {
    const count = new Map<string, number>();
    const add = (k: string, n = 1) => count.set(k, (count.get(k) ?? 0) + n);
    const pts = new Map<string, Pt>();
    for (const e of els) {
      for (const q of pinsOf(e)) {
        add(key(q));
        pts.set(key(q), q);
      }
    }
    for (const w of els.filter((e) => e.type === 'W')) for (const [k, pt] of pts) if (onSegmentInterior(pt, w.a, w.b)) add(k, 2);
    const dots: Pt[] = [], open: Pt[] = [];
    for (const [k, n] of count) {
      if (n >= 3) dots.push(pts.get(k)!);
      if (n === 1) open.push(pts.get(k)!);
    }
    return { dots, open };
  }, [els]);

  const selected = els.find((e) => e.id === p.selectedId);
  const drawing = TWO_CLICK.includes(p.tool);
  const oneClick = ONE_CLICK.includes(p.tool);
  const second = SECOND_IS_A.includes(p.tool);
  let previewEl: Element | null =
    drawing && start && hover && (hover.x !== start.x || hover.y !== start.y)
      ? { id: 'preview', type: p.tool as ElementType, label: '', value: DEFAULTS[p.tool as ElementType] ?? 0, a: second ? hover : start, b: second ? start : hover, closed: true }
      : null;
  if ((p.tool === 'OA' || p.tool === 'XF') && hover) {
    const f = footprint(p.tool, hover);
    previewEl = { id: 'preview', type: p.tool, label: '', value: 2, a: f.a!, b: f.b!, ...f, xmode: 'ideal' };
  }
  const labelOf = (id?: string) => els.find((x) => x.id === id)?.label;
  const multiSet = new Set(p.multi);
  const boxPreview = new Set(boxRect ? inRect(boxRect) : []);
  // bounding box of the multi-selection (world px)
  let mb: { x0: number; y0: number; x1: number; y1: number } | null = null;
  if (p.multi.length && !boxRect) {
    const ps = els.filter((e) => multiSet.has(e.id)).flatMap((e) => pinsOf(e));
    if (ps.length) {
      const pad = 26;
      mb = { x0: Math.min(...ps.map((q) => q.x)) * G - pad, y0: Math.min(...ps.map((q) => q.y)) * G - pad, x1: Math.max(...ps.map((q) => q.x)) * G + pad, y1: Math.max(...ps.map((q) => q.y)) * G + pad };
    }
  }
  const k = 1 / view.s; // keep overlay controls the same size on screen
  const ctrlEl = selected && selected.ctrl ? els.find((x) => x.id === selected.ctrl) : undefined;

  return (
    <>
    <svg
      ref={svgRef}
      className={`canvas tool-${p.tool} ${panning ? 'panning' : ''}`}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerLeave={() => setHover(null)}
      onWheel={onWheel}
      onContextMenu={(e) => {
        e.preventDefault();
        setStart(null);
      }}
      onDoubleClick={(ev) => {
        if (p.tool === 'W') setStart(null);
        const id = (ev.target as SVGElement).closest('[data-id]')?.getAttribute('data-id') ?? lastDownId.current;
        if (id && (p.tool === 'select' || p.tool === 'box')) openRename(id);
      }}
    >
      <defs>
        {/* graph paper: a fine line on every grid step, a stronger one every 5 steps, dots where parts snap */}
        <pattern id="grid1" width={G} height={G} patternUnits="userSpaceOnUse">
          <path d={`M${G},0 L0,0 0,${G}`} className="grid-minor" />
          <circle cx={0} cy={0} r={1.3} className="griddot" />
        </pattern>
        <pattern id="grid" width={G * 5} height={G * 5} patternUnits="userSpaceOnUse">
          <rect width={G * 5} height={G * 5} fill="url(#grid1)" />
          <path d={`M${G * 5},0 L0,0 0,${G * 5}`} className="grid-major" />
        </pattern>
      </defs>
      <g transform={`translate(${view.x},${view.y}) scale(${view.s})`}>
        <rect x={-4000} y={-4000} width={8000} height={8000} fill="url(#grid)" />
        {p.meshes?.map((m) => {
          const cx = m.cx * G, cy = m.cy * G, r = m.r * G;
          const a0 = -Math.PI * 0.75, a1 = a0 + Math.PI * 1.6;
          const x0 = cx + r * Math.cos(a0), y0 = cy + r * Math.sin(a0), x1 = cx + r * Math.cos(a1), y1 = cy + r * Math.sin(a1);
          // clockwise on screen: tangent = (-sin, cos)
          const dir = (Math.atan2(Math.cos(a1), -Math.sin(a1)) * 180) / Math.PI;
          return (
            <g key={m.name} className="mesh">
              <path d={`M${x0},${y0} A${r},${r} 0 1 1 ${x1},${y1}`} />
              <polygon points="-2,-6 10,0 -2,6" transform={`translate(${x1},${y1}) rotate(${dir})`} className="mesharrowhead" />
              <text x={cx} y={cy} textAnchor="middle" dominantBaseline="middle">
                I<tspan baselineShift="sub" fontSize="10">{m.name.slice(2)}</tspan>
              </text>
            </g>
          );
        })}
        {els.map((e) => (
          <g key={e.id} data-id={e.id} style={{ pointerEvents: drawing || oneClick ? 'none' : undefined }}>
            <ElementShape
              e={e}
              selected={e.id === p.selectedId || multiSet.has(e.id) || boxPreview.has(e.id)}
              highlighted={p.highlight.has(e.id) || e.id === ctrlEl?.id}
              dim={p.highlight.size > 0 && !p.highlight.has(e.id) && e.type !== 'W'}
              ctrlLabel={labelOf(e.ctrl)}
            />
          </g>
        ))}
        {dots.map((d) => (
          <circle key={`d${d.x},${d.y}`} cx={d.x * G} cy={d.y * G} r={3.6} className="junction" />
        ))}
        {open.map((d) => (
          <circle key={`o${d.x},${d.y}`} cx={d.x * G} cy={d.y * G} r={4} className="openend">
            <title>Not connected</title>
          </circle>
        ))}
        {p.showNodes &&
          p.netlist.nodeInfo.map((n) => (
            <g key={n.id} className={`nodetag ${n.isRef ? 'ref' : ''}`} transform={`translate(${n.anchor.x * G - 13},${n.anchor.y * G - 13})`}>
              <circle r={9} />
              <text textAnchor="middle" dominantBaseline="central">
                {n.name}
              </text>
              <title>{n.isRef ? 'Reference node (0 V)' : `Node ${n.name}`}</title>
            </g>
          ))}
        {ctrlEl && selected && <CtrlMark ctrl={ctrlEl} voltage={selected.type === 'E' || selected.type === 'G'} />}
        {selected && selected.type !== 'GND' && selected.type !== 'OA' && selected.type !== 'XF' && p.tool === 'select' && (
          <>
            {(['a', 'b'] as const).map((w) => (
              <circle key={w} data-handle={w} cx={selected[w].x * G} cy={selected[w].y * G} r={6} className="handle" />
            ))}
          </>
        )}
        {p.marks?.map((m, i) => (
          <text key={`m${i}`} className="mark" x={m.at.x * G + 8} y={m.at.y * G - 8}>
            {m.label}
          </text>
        ))}
        {previewEl && <ElementShape e={previewEl} preview />}
        {boxRect && (
          <rect
            className="boxsel"
            x={Math.min(boxRect.x0, boxRect.x1)}
            y={Math.min(boxRect.y0, boxRect.y1)}
            width={Math.abs(boxRect.x1 - boxRect.x0)}
            height={Math.abs(boxRect.y1 - boxRect.y0)}
            strokeWidth={1.5 * k}
          />
        )}
        {mb && (
          <g className="multisel">
            <rect className="multibox" x={mb.x0} y={mb.y0} width={mb.x1 - mb.x0} height={mb.y1 - mb.y0} strokeWidth={1.5 * k} strokeDasharray={`${6 * k} ${4 * k}`} rx={8 * k} />
            <g transform={`translate(${mb.x0},${mb.y0}) scale(${k})`} className="multicount">
              <rect x={0} y={-24} width={96} height={20} rx={10} />
              <text x={48} y={-14} textAnchor="middle" dominantBaseline="central">
                {p.multi.length} selected
              </text>
            </g>
            <g data-action="delete-multi" className="multidel" transform={`translate(${mb.x1},${mb.y0}) scale(${k})`}>
              <title>Delete the selected parts (Delete key)</title>
              <circle r={13} />
              <path d="M-5,-5 L5,5 M5,-5 L-5,5" />
            </g>
          </g>
        )}
        {(drawing || oneClick) && hover && <circle cx={hover.x * G} cy={hover.y * G} r={5} className="cursor" />}
        {start && <circle cx={start.x * G} cy={start.y * G} r={5} className="start" />}
      </g>
    </svg>
    {rename && (
      <div className="rename-pop" style={{ left: rename.x, top: rename.y }} onPointerDown={(e) => e.stopPropagation()}>
        <label>Rename</label>
        <input
          autoFocus
          value={rename.text}
          onChange={(e) => setRename({ ...rename, text: e.target.value, err: undefined })}
          onFocus={(e) => e.target.select()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') commitRename();
            if (e.key === 'Escape') setRename(null);
          }}
          onBlur={commitRename}
        />
        {rename.err && <div className="rename-err">{rename.err}</div>}
      </div>
    )}
    </>
  );
}

/** Shows which way the controlling voltage / current of a dependent source is measured. */
function CtrlMark({ ctrl, voltage }: { ctrl: Element; voltage: boolean }) {
  const a = { x: ctrl.a.x * G, y: ctrl.a.y * G }, b = { x: ctrl.b.x * G, y: ctrl.b.y * G };
  const L = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const u = { x: (b.x - a.x) / L, y: (b.y - a.y) / L };
  let n = { x: -u.y, y: u.x };
  if (n.y > 0.01 || (Math.abs(n.y) <= 0.01 && n.x < 0)) n = { x: -n.x, y: -n.y };
  const side = -14;
  if (voltage) {
    const p1 = { x: a.x + u.x * 10 + n.x * side, y: a.y + u.y * 10 + n.y * side };
    const p2 = { x: b.x - u.x * 10 + n.x * side, y: b.y - u.y * 10 + n.y * side };
    return (
      <g className="ctrlmark">
        <text x={p1.x} y={p1.y} textAnchor="middle" dominantBaseline="central">+</text>
        <text x={p2.x} y={p2.y} textAnchor="middle" dominantBaseline="central">−</text>
      </g>
    );
  }
  const m = { x: (a.x + b.x) / 2 + n.x * side, y: (a.y + b.y) / 2 + n.y * side };
  const ang = (Math.atan2(u.y, u.x) * 180) / Math.PI;
  return (
    <g className="ctrlmark" transform={`translate(${m.x},${m.y}) rotate(${ang})`}>
      <line x1={-12} y1={0} x2={10} y2={0} />
      <polygon points="12,0 4,-4 4,4" />
    </g>
  );
}
