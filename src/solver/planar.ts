import type { Circuit, Pt } from '../model/types';
import { key, onSegmentInterior } from '../model/netlist';

/** Geometric edge of the drawing: a component or a piece of wire. */
export interface GEdge {
  id: number;
  u: string; // point key
  v: string;
  el: string | null; // element id, null for wire pieces
}

export interface Face {
  halfEdges: { edge: GEdge; from: string; to: string }[]; // in clockwise (screen) order
  area: number; // screen-area, positive
  cx: number;
  cy: number;
}

export interface PlanarResult {
  ok: boolean;
  reason?: string;
  faces: Face[]; // inner faces only (meshes), each oriented clockwise on screen
  edgeFaces: Map<number, [number | null, number | null]>; // edge id -> faces on its two sides (null = outside)
  edges: GEdge[];
  pts: Map<string, Pt>;
}

function segIntersectProper(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  const o = (p: Pt, q: Pt, r: Pt) => Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
  const o1 = o(a, b, c), o2 = o(a, b, d), o3 = o(c, d, a), o4 = o(c, d, b);
  if (o1 !== o2 && o3 !== o4 && o1 !== 0 && o2 !== 0 && o3 !== 0 && o4 !== 0) return true;
  return false;
}

function collinearOverlap(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  const cross = (p: Pt, q: Pt, r: Pt) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  if (cross(a, b, c) !== 0 || cross(a, b, d) !== 0) return false;
  return onSegmentInterior(c, a, b) || onSegmentInterior(d, a, b) || onSegmentInterior(a, c, d) || onSegmentInterior(b, c, d) ||
    ((a.x === c.x && a.y === c.y && b.x === d.x && b.y === d.y) || (a.x === d.x && a.y === d.y && b.x === c.x && b.y === c.y));
}

/** Build the planar graph of the drawing and find its meshes (inner faces). */
export function findMeshes(circuit: Circuit): PlanarResult {
  const pts = new Map<string, Pt>();
  const els = circuit.elements.filter((e) => e.type !== 'GND' && !(e.a.x === e.b.x && e.a.y === e.b.y));
  for (const e of els) {
    pts.set(key(e.a), e.a);
    pts.set(key(e.b), e.b);
  }
  const edges: GEdge[] = [];
  const seenWire = new Set<string>();
  for (const e of els) {
    if (e.type !== 'W') {
      edges.push({ id: edges.length, u: key(e.a), v: key(e.b), el: e.id });
      continue;
    }
    // split wire at every point lying on it
    const inner = [...pts.values()].filter((p) => onSegmentInterior(p, e.a, e.b));
    inner.sort((p, q) => Math.hypot(p.x - e.a.x, p.y - e.a.y) - Math.hypot(q.x - e.a.x, q.y - e.a.y));
    const chain = [e.a, ...inner, e.b];
    for (let i = 0; i + 1 < chain.length; i++) {
      const u = key(chain[i]), v = key(chain[i + 1]);
      const k = u < v ? `${u}|${v}` : `${v}|${u}`;
      if (seenWire.has(k)) continue;
      seenWire.add(k);
      edges.push({ id: edges.length, u, v, el: null });
    }
  }
  const P = (k: string) => pts.get(k)!;

  // crossing check
  for (let i = 0; i < edges.length; i++)
    for (let j = i + 1; j < edges.length; j++) {
      const a = P(edges[i].u), b = P(edges[i].v), c = P(edges[j].u), d = P(edges[j].v);
      if (segIntersectProper(a, b, c, d))
        return { ok: false, reason: 'Two lines cross each other in the drawing, so the meshes are not well defined. Redraw it without crossings (or use nodal analysis).', faces: [], edgeFaces: new Map(), edges, pts };
      if (collinearOverlap(a, b, c, d) && (edges[i].el || edges[j].el))
        return { ok: false, reason: 'A component overlaps another line in the drawing. Move it so lines only meet at their ends.', faces: [], edgeFaces: new Map(), edges, pts };
    }

  // half-edge structure
  type HE = { edge: GEdge; from: string; to: string; ang: number; face?: number };
  const out = new Map<string, HE[]>();
  const hes: HE[] = [];
  for (const e of edges) {
    for (const [f, t] of [[e.u, e.v], [e.v, e.u]] as const) {
      const a = P(f), b = P(t);
      const h: HE = { edge: e, from: f, to: t, ang: Math.atan2(b.y - a.y, b.x - a.x) };
      hes.push(h);
      out.set(f, [...(out.get(f) ?? []), h]);
    }
  }
  for (const list of out.values()) list.sort((p, q) => p.ang - q.ang);
  const twin = (h: HE) => out.get(h.to)!.find((x) => x.edge === h.edge && x.to === h.from)!;
  // next half-edge: at the end vertex, take the next edge clockwise (on screen) after the twin
  const next = (h: HE): HE => {
    const list = out.get(h.to)!;
    const t = twin(h);
    const i = list.indexOf(t);
    return list[(i - 1 + list.length) % list.length];
  };

  const rawFaces: { hs: HE[]; area: number }[] = [];
  for (const h of hes) {
    if (h.face !== undefined) continue;
    const hs: HE[] = [];
    let cur = h;
    const fi = rawFaces.length;
    while (cur.face === undefined) {
      cur.face = fi;
      hs.push(cur);
      cur = next(cur);
    }
    let area = 0;
    for (const x of hs) {
      const a = P(x.from), b = P(x.to);
      area += a.x * b.y - b.x * a.y;
    }
    rawFaces.push({ hs, area: area / 2 });
  }
  // With this "next" rule every inner face is walked clockwise on screen (positive shoelace area
  // with y pointing down) and every outer boundary comes out negative or zero.
  const sign = 1;
  const faces: Face[] = [];
  const faceIndex = new Map<number, number>();
  rawFaces.forEach((f, i) => {
    if (Math.sign(f.area) !== sign || Math.abs(f.area) < 1e-9) return;
    // skip faces bounded only by wires (an ideal wire loop carries an arbitrary current)
    if (!f.hs.some((h) => h.edge.el)) return;
    const hs = f.hs.map((h) => ({ edge: h.edge, from: h.from, to: h.to }));
    let cx = 0, cy = 0, A6 = 0;
    for (const h of hs) {
      const a = P(h.from), b = P(h.to);
      const cr = a.x * b.y - b.x * a.y;
      A6 += cr;
      cx += (a.x + b.x) * cr;
      cy += (a.y + b.y) * cr;
    }
    faceIndex.set(i, faces.length);
    faces.push({ halfEdges: hs, area: Math.abs(f.area), cx: cx / (3 * A6), cy: cy / (3 * A6) });
  });
  // order meshes: top-to-bottom rows, then left-to-right
  const order = faces.map((_, i) => i).sort((i, j) => {
    const dy = faces[i].cy - faces[j].cy;
    if (Math.abs(dy) > 1.5) return dy;
    return faces[i].cx - faces[j].cx;
  });
  const remap = new Map(order.map((old, nw) => [old, nw]));
  const sorted = order.map((i) => faces[i]);
  const edgeFaces = new Map<number, [number | null, number | null]>();
  for (const e of edges) {
    const hs = hes.filter((h) => h.edge === e);
    const fs = hs.map((h) => {
      const fi = faceIndex.get(h.face!);
      return fi === undefined ? null : remap.get(fi)!;
    });
    edgeFaces.set(e.id, [fs[0], fs[1]]);
  }
  return { ok: true, faces: sorted, edgeFaces, edges, pts };
}
