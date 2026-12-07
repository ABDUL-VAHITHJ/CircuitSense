import type { Circuit, CompType, Element, Pt } from './types';
import { isComp } from './types';

/** A branch of the electrical network (wires already merged into nodes). */
export interface NetBranch {
  id: string; // element id
  label: string;
  type: CompType;
  value: number;
  n1: string; // node at terminal a (V: + terminal, I: arrow head, op-amp: − input, transformer: primary dot)
  n2: string; // node at terminal b
  n3?: string; // op-amp output, transformer secondary dot
  n4?: string; // transformer secondary other end
  el?: Element; // the drawn element (extra parameters live here)
}

/** Grid points of an element's terminals, in order a, b, (c, d). */
export function pinsOf(e: Element): Pt[] {
  if (e.type === 'GND') return [e.a];
  if (e.type === 'OA') return [e.a, e.b, e.c ?? e.a];
  if (e.type === 'XF') return [e.a, e.b, e.c ?? e.a, e.d ?? e.b];
  return [e.a, e.b];
}

export interface Network {
  nodes: string[]; // node ids (includes ref)
  ref: string;
  names: Record<string, string>; // node id -> display name ("A", "B", "0")
  branches: NetBranch[];
}

export interface NodeInfo {
  id: string;
  name: string;
  keys: string[]; // grid points belonging to this node
  anchor: Pt; // where to draw the node tag
  isRef: boolean;
}

export interface Issue {
  level: 'error' | 'warning';
  text: string;
  elements?: string[];
}

export interface Netlist {
  network: Network;
  nodeInfo: NodeInfo[];
  pointToNode: Map<string, string>;
  issues: Issue[];
  refFromGround: boolean;
}

export const key = (p: Pt) => `${p.x},${p.y}`;
export const parseKey = (k: string): Pt => {
  const [x, y] = k.split(',').map(Number);
  return { x, y };
};
export const samePt = (a: Pt, b: Pt) => a.x === b.x && a.y === b.y;

/** True if p lies strictly between a and b on the segment a-b. */
export function onSegmentInterior(p: Pt, a: Pt, b: Pt): boolean {
  const cross = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
  if (cross !== 0) return false;
  const dot = (p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y);
  const len2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
  return dot > 0 && dot < len2;
}

class UnionFind {
  parent = new Map<string, string>();
  find(x: string): string {
    if (!this.parent.has(x)) this.parent.set(x, x);
    let r = x;
    while (this.parent.get(r) !== r) r = this.parent.get(r)!;
    let c = x;
    while (c !== r) {
      const n = this.parent.get(c)!;
      this.parent.set(c, r);
      c = n;
    }
    return r;
  }
  union(a: string, b: string) {
    const ra = this.find(a), rb = this.find(b);
    if (ra !== rb) this.parent.set(ra, rb);
  }
}

const isTwoTerminal = (e: Element) => isComp(e.type);

export function nodeLetter(i: number): string {
  let s = '';
  i += 1;
  while (i > 0) {
    const m = (i - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    i = Math.floor((i - 1) / 26);
  }
  return s;
}

/** Turn the drawn schematic into an electrical network (nodes + branches). */
export function buildNetlist(circuit: Circuit): Netlist {
  const issues: Issue[] = [];
  const uf = new UnionFind();
  const els = circuit.elements;
  const wires = els.filter((e) => e.type === 'W');
  const grounds = els.filter((e) => e.type === 'GND');
  const comps = els.filter(isTwoTerminal);

  // all interesting points
  const pts = new Map<string, Pt>();
  for (const e of els) for (const p of pinsOf(e)) pts.set(key(p), p);
  for (const k of pts.keys()) uf.find(k);

  // wires join their ends and any point lying on them
  for (const w of wires) {
    uf.union(key(w.a), key(w.b));
    for (const [k, p] of pts) if (onSegmentInterior(p, w.a, w.b)) uf.union(k, key(w.a));
  }
  // all ground symbols are the same node
  for (let i = 1; i < grounds.length; i++) uf.union(key(grounds[0].a), key(grounds[i].a));

  // collect electrical nodes (only those touching a component terminal)
  const groupPoints = new Map<string, string[]>();
  for (const k of pts.keys()) {
    const r = uf.find(k);
    if (!groupPoints.has(r)) groupPoints.set(r, []);
    groupPoints.get(r)!.push(k);
  }
  const termCount = new Map<string, number>();
  const degenerate = (c: Element) => {
    const ps = pinsOf(c).map(key);
    return new Set(ps).size < ps.length;
  };
  for (const c of comps) {
    if (degenerate(c)) {
      issues.push({ level: 'error', text: `${c.label} has two terminals on the same point. Drag one end to a new spot.`, elements: [c.id] });
      continue;
    }
    for (const p of pinsOf(c)) {
      const r = uf.find(key(p));
      termCount.set(r, (termCount.get(r) ?? 0) + 1);
    }
  }
  const groundRoot = grounds.length ? uf.find(key(grounds[0].a)) : null;
  const roots = [...termCount.keys()];

  // choose reference node
  let refRoot: string | null = null;
  let refFromGround = false;
  if (groundRoot && termCount.has(groundRoot)) {
    refRoot = groundRoot;
    refFromGround = true;
  } else if (roots.length) {
    // textbook habit: the node with the most branches, preferring the lowest one on screen
    const lowest = (r: string) => Math.max(...groupPoints.get(r)!.map((k) => parseKey(k).y));
    refRoot = roots.slice().sort((a, b) => termCount.get(b)! - termCount.get(a)! || lowest(b) - lowest(a))[0];
    if (groundRoot) issues.push({ level: 'warning', text: 'The ground symbol is not connected to any component, so a reference node was chosen automatically.' });
  }

  const anchorOf = (r: string): Pt => {
    const ps = groupPoints.get(r)!.map(parseKey);
    ps.sort((p, q) => p.y - q.y || p.x - q.x);
    return ps[0];
  };
  const others = roots.filter((r) => r !== refRoot).sort((a, b) => {
    const pa = anchorOf(a), pb = anchorOf(b);
    return pa.y - pb.y || pa.x - pb.x;
  });

  const rootToId = new Map<string, string>();
  const nodeInfo: NodeInfo[] = [];
  const names: Record<string, string> = {};
  if (refRoot) {
    rootToId.set(refRoot, 'n0');
    names['n0'] = '0';
    const ps = groupPoints.get(refRoot)!.map(parseKey).sort((p, q) => q.y - p.y || p.x - q.x);
    nodeInfo.push({ id: 'n0', name: '0', keys: groupPoints.get(refRoot)!, anchor: ps[0], isRef: true });
  }
  others.forEach((r, i) => {
    const id = `n${i + 1}`;
    rootToId.set(r, id);
    names[id] = nodeLetter(i);
    nodeInfo.push({ id, name: nodeLetter(i), keys: groupPoints.get(r)!, anchor: anchorOf(r), isRef: false });
  });

  const pointToNode = new Map<string, string>();
  for (const [r, ks] of groupPoints) {
    const id = rootToId.get(r);
    if (id) for (const k of ks) pointToNode.set(k, id);
  }

  const branches: NetBranch[] = [];
  const unit: Record<string, string> = { R: 'resistance', C: 'capacitance', L: 'inductance' };
  for (const c of comps) {
    if (degenerate(c)) continue;
    const [n1, n2, n3, n4] = pinsOf(c).map((p) => pointToNode.get(key(p))!);
    if ((c.type === 'R' || c.type === 'C' || c.type === 'L') && !(c.value > 0)) {
      issues.push({ level: 'error', text: `${c.label} needs a ${unit[c.type]} greater than 0.`, elements: [c.id] });
    }
    if ((c.type === 'E' || c.type === 'G' || c.type === 'H' || c.type === 'F') && !els.some((x) => x.id === c.ctrl && isComp(x.type) && x.id !== c.id)) {
      issues.push({ level: 'error', text: `${c.label} is a dependent source: click it and choose which element's ${c.type === 'E' || c.type === 'G' ? 'voltage' : 'current'} controls it.`, elements: [c.id] });
    }
    if (c.type === 'XF') {
      if (!(c.value > 0)) issues.push({ level: 'error', text: `${c.label} needs a ${c.xmode === 'coupled' ? 'primary inductance L1' : 'turns ratio'} greater than 0.`, elements: [c.id] });
      if (c.xmode === 'coupled' && !((c.L2 ?? 0) > 0)) issues.push({ level: 'error', text: `${c.label} needs a secondary inductance L2 greater than 0.`, elements: [c.id] });
      if (c.xmode === 'coupled' && (c.M ?? 0) ** 2 > c.value * (c.L2 ?? 0) * (1 + 1e-9))
        issues.push({ level: 'warning', text: `${c.label}: the mutual inductance M is larger than √(L1·L2), so the coupling coefficient k > 1 (not physical).`, elements: [c.id] });
    }
    if (n1 === n2 && c.type !== 'OA' && c.type !== 'XF') {
      if ((c.type === 'V' || c.type === 'E' || c.type === 'H') && (c.value !== 0 || c.type !== 'V'))
        issues.push({ level: 'error', text: `${c.label} is shorted by a wire (both terminals on the same node). Check the wiring.`, elements: [c.id] });
      else if (c.type !== 'SC' && c.type !== 'SW') issues.push({ level: 'warning', text: `${c.label} is shorted (both ends on node ${names[n1]}), so it carries no current.`, elements: [c.id] });
    }
    if (c.type === 'OA' && n1 === n2) issues.push({ level: 'warning', text: `${c.label}: both op-amp inputs are on the same node.`, elements: [c.id] });
    branches.push({ id: c.id, label: c.label, type: c.type as CompType, value: c.value, n1, n2, n3, n4, el: c });
  }

  // dangling ends
  for (const [r, n] of termCount) {
    if (n === 1) {
      const c = comps.find((c) => pinsOf(c).some((p) => uf.find(key(p)) === r));
      if (c && c.type !== 'OC') issues.push({ level: 'warning', text: `${c.label} has an end that is not connected to anything.`, elements: [c.id] });
    }
  }

  // connectivity check
  if (refRoot && branches.length) {
    const adj = new Map<string, string[]>();
    const link = (x: string, y: string) => {
      adj.set(x, [...(adj.get(x) ?? []), y]);
      adj.set(y, [...(adj.get(y) ?? []), x]);
    };
    for (const b of branches) {
      link(b.n1, b.n2);
      if (b.n3) link(b.n1, b.n3); // transformer windings are magnetically linked
      if (b.n4) link(b.n3!, b.n4);
      if (b.type === 'OA') link(b.n3!, 'n0'); // op-amp output is referenced to ground
    }
    const seen = new Set(['n0']);
    const stack = ['n0'];
    while (stack.length) for (const m of adj.get(stack.pop()!) ?? []) if (!seen.has(m)) (seen.add(m), stack.push(m));
    const missing = nodeInfo.filter((n) => !seen.has(n.id));
    if (missing.length)
      issues.push({ level: 'error', text: `The circuit has separate pieces that are not connected (nodes ${missing.map((n) => n.name).join(', ')}). Connect them with a wire or delete the extra part.` });
  }
  if (!comps.length) issues.push({ level: 'error', text: 'Add some components first (or upload a circuit image).' });
  else if (!comps.some((c) => c.type === 'V' || c.type === 'I'))
    issues.push({ level: 'warning', text: 'There is no voltage or current source, so every current will be zero.' });

  return {
    network: { nodes: nodeInfo.map((n) => n.id), ref: 'n0', names, branches },
    nodeInfo,
    pointToNode,
    issues,
    refFromGround,
  };
}

/** Human description of where an element sits, e.g. "between A and B". */
export function describeBranch(net: Network, b: NetBranch): string {
  return `between node ${net.names[b.n1]} and node ${net.names[b.n2]}`;
}
