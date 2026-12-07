import type { Network } from '../model/netlist';
import { fmtNum, texEng } from '../model/units';
import { texLabel } from './expr';
import type { Step } from './types';

export type Tree =
  | { kind: 'leaf'; id: string; tex: string; value: number }
  | { kind: 'series' | 'parallel'; tex: string; value: number; a: Tree; b: Tree };

interface Res {
  tree: Tree;
  n1: string;
  n2: string;
}

export interface SPResult {
  steps: Step[];
  req: number | null; // null = not reducible by series/parallel steps
  tree: Tree | null;
  zeroCurrent: { id: string; why: string }[];
  /** a delta-wye conversion was used (the tree cannot be expanded back) */
  deltaY?: boolean;
}

const leafIds = (t: Tree): string[] => (t.kind === 'leaf' ? [t.id] : [...leafIds(t.a), ...leafIds(t.b)]);

export type SPKind = 'R' | 'C' | 'L';

const KIND = {
  R: { sym: 'R', unit: 'Ω', word: 'resistor', words: 'resistors', what: 'resistance' },
  L: { sym: 'L', unit: 'H', word: 'inductor', words: 'inductors', what: 'inductance' },
  C: { sym: 'C', unit: 'F', word: 'capacitor', words: 'capacitors', what: 'capacitance' },
} as const;

/**
 * Reduce the elements between terminals P and Q with series / parallel steps (and, if allowed,
 * delta-wye conversions for bridges), recording every step for the student.
 * Works for resistors, inductors (same rules as resistors) and capacitors (rules swapped).
 * Internally every element is an "impedance-like" number z: z = R, z = L, or z = 1/C.
 */
export function reduceSP(
  resistors: { id: string; label: string; value: number; n1: string; n2: string }[],
  P: string,
  Q: string,
  names: Record<string, string>,
  opts: { kind?: SPKind; deltaY?: boolean } = {},
): SPResult {
  const kind = opts.kind ?? 'R';
  const K = KIND[kind];
  const toZ = (v: number) => (kind === 'C' ? 1 / v : v);
  const fromZ = (z: number) => (kind === 'C' ? 1 / z : z);
  const steps: Step[] = [];
  const zero: { id: string; why: string }[] = [];
  const nm = (n: string) => names[n] ?? n;
  let list: Res[] = resistors.map((r) => ({ tree: { kind: 'leaf', id: r.id, tex: texLabel(r.label), value: r.value }, n1: r.n1, n2: r.n2 }));
  let counter = 0;
  let usedDeltaY = false;
  const hl = (r: Res) => leafIds(r.tree);
  const val = (v: number) => texEng(v, K.unit);
  const num = (v: number) => (kind === 'C' ? texEng(v, '').trim() || fmtNum(v) : fmtNum(v));

  if (P === Q) {
    steps.push({ title: 'Terminals are shorted', text: `Both terminals are the same node (${nm(P)}), so the ${K.what} between them is ${kind === 'C' ? 'not defined (a short)' : `0 ${K.unit}`}.` });
    return { steps, req: kind === 'C' ? Infinity : 0, tree: null, zeroCurrent: zero };
  }
  // drop elements not connected to the terminals
  const reach = new Set([P]);
  let grow = true;
  while (grow) {
    grow = false;
    for (const r of list)
      if (reach.has(r.n1) !== reach.has(r.n2)) {
        reach.add(r.n1);
        reach.add(r.n2);
        grow = true;
      }
  }
  if (!reach.has(Q)) {
    steps.push({ title: 'No path between the terminals', text: `There is no ${K.word} path from ${nm(P)} to ${nm(Q)}, so ${kind === 'C' ? 'the capacitance between them is 0 (an open circuit)' : `the ${K.what} is infinite (open circuit)`}.` });
    return { steps, req: kind === 'C' ? 0 : Infinity, tree: null, zeroCurrent: zero };
  }
  const islands = list.filter((r) => !reach.has(r.n1));
  if (islands.length) {
    islands.forEach((r) => zero.push({ id: leafIds(r.tree)[0], why: 'not connected to the terminals' }));
    list = list.filter((r) => reach.has(r.n1));
  }

  const seriesRule = kind === 'C' ? 'capacitors in series combine like resistors in parallel: $\\frac{1}{C} = \\frac{1}{C_1} + \\frac{1}{C_2}$, or product ÷ sum for two' : `${K.words} in series simply add`;
  const parallelRule = kind === 'C' ? 'capacitors in parallel simply **add** (the plates act like one bigger plate)' : kind === 'L' ? 'inductors in parallel combine like resistors in parallel: product ÷ sum for two' : 'for two resistors: product ÷ sum';

  for (let guard = 0; guard < 300; guard++) {
    // 1. shorted elements
    const sh = list.find((r) => r.n1 === r.n2);
    if (sh) {
      list = list.filter((r) => r !== sh);
      hl(sh).forEach((id) => zero.push({ id, why: 'shorted' }));
      steps.push({
        title: `${sh.tree.tex.replace(/[_{}]/g, '')} is shorted`,
        text: `Both ends of $${sh.tree.tex}$ end up on the same node (${nm(sh.n1)}), so a wire bypasses it. It plays no part; remove it.`,
        highlight: hl(sh),
      });
      continue;
    }
    // 2. dangling elements
    const deg = new Map<string, number>();
    for (const r of list) for (const n of [r.n1, r.n2]) deg.set(n, (deg.get(n) ?? 0) + 1);
    const dang = list.find((r) => [r.n1, r.n2].some((n) => n !== P && n !== Q && deg.get(n) === 1));
    if (dang) {
      list = list.filter((r) => r !== dang);
      hl(dang).forEach((id) => zero.push({ id, why: 'one end is open' }));
      steps.push({
        title: `Remove dangling $${dang.tree.tex}$`,
        text: `One end of $${dang.tree.tex}$ connects to nothing else, so ${kind === 'C' ? 'it cannot take any charge' : 'no current can flow through it'}. It does not affect the ${K.what}; remove it.`,
        highlight: hl(dang),
      });
      continue;
    }
    // 3. parallel pair
    let par: [Res, Res] | null = null;
    outer: for (let i = 0; i < list.length; i++)
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i], b = list[j];
        if ((a.n1 === b.n1 && a.n2 === b.n2) || (a.n1 === b.n2 && a.n2 === b.n1)) {
          par = [a, b];
          break outer;
        }
      }
    if (par) {
      const [a, b] = par;
      const za = toZ(a.tree.value), zb = toZ(b.tree.value);
      const v = fromZ((za * zb) / (za + zb));
      const tex = `${K.sym}_{eq${++counter}}`;
      const merged: Res = { tree: { kind: 'parallel', tex, value: v, a: a.tree, b: b.tree }, n1: a.n1, n2: a.n2 };
      list = [...list.filter((r) => r !== a && r !== b), merged];
      steps.push({
        title: `Parallel: $${a.tree.tex}$ and $${b.tree.tex}$`,
        text: `Both connect node ${nm(a.n1)} to node ${nm(a.n2)}, so they are in **parallel** (same voltage across both). Rule: ${parallelRule}.`,
        math: [
          kind === 'C'
            ? `${tex} = ${a.tree.tex} + ${b.tree.tex} = ${num(a.tree.value)} + ${num(b.tree.value)} = ${val(v)}`
            : `${tex} = ${a.tree.tex} \\parallel ${b.tree.tex} = \\frac{${fmtNum(a.tree.value)} \\times ${fmtNum(b.tree.value)}}{${fmtNum(a.tree.value)} + ${fmtNum(b.tree.value)}} = ${val(v)}`,
        ],
        highlight: [...hl(a), ...hl(b)],
      });
      continue;
    }
    // 4. series pair through a node that only these two touch
    let ser: { n: string; a: Res; b: Res } | null = null;
    for (const [n, d] of deg) {
      if (d !== 2 || n === P || n === Q) continue;
      const two = list.filter((r) => r.n1 === n || r.n2 === n);
      if (two.length === 2) {
        ser = { n, a: two[0], b: two[1] };
        break;
      }
    }
    if (ser) {
      const { n, a, b } = ser;
      const endA = a.n1 === n ? a.n2 : a.n1;
      const endB = b.n1 === n ? b.n2 : b.n1;
      const v = fromZ(toZ(a.tree.value) + toZ(b.tree.value));
      const tex = `${K.sym}_{eq${++counter}}`;
      const merged: Res = { tree: { kind: 'series', tex, value: v, a: a.tree, b: b.tree }, n1: endA, n2: endB };
      list = [...list.filter((r) => r !== a && r !== b), merged];
      const internal = n.startsWith('★');
      steps.push({
        title: `Series: $${a.tree.tex}$ and $${b.tree.tex}$`,
        text: `${internal ? 'The star point' : `Node ${nm(n)}`} only joins these two, so the same ${kind === 'C' ? '**charge**' : 'current'} goes through both: they are in **series**. Rule: ${seriesRule}.`,
        math: [
          kind === 'C'
            ? `${tex} = \\frac{${a.tree.tex}\\, ${b.tree.tex}}{${a.tree.tex} + ${b.tree.tex}} = \\frac{${num(a.tree.value)} \\times ${num(b.tree.value)}}{${num(a.tree.value)} + ${num(b.tree.value)}} = ${val(v)}`
            : `${tex} = ${a.tree.tex} + ${b.tree.tex} = ${fmtNum(a.tree.value)} + ${fmtNum(b.tree.value)} = ${val(v)}`,
        ],
        highlight: [...hl(a), ...hl(b)],
      });
      continue;
    }
    // 5. bridge: convert a delta (triangle) into a wye (star)
    if (opts.deltaY && list.length >= 3) {
      let tri: [Res, Res, Res, string, string, string] | null = null;
      const between = (x: string, y: string) => list.find((r) => (r.n1 === x && r.n2 === y) || (r.n1 === y && r.n2 === x));
      search: for (const r1 of list) {
        const [x, y] = [r1.n1, r1.n2];
        for (const r2 of list) {
          if (r2 === r1) continue;
          const w = r2.n1 === y ? r2.n2 : r2.n2 === y ? r2.n1 : null;
          if (!w || w === x) continue;
          const r3 = between(w, x);
          if (r3 && r3 !== r1 && r3 !== r2) {
            tri = [r1, r2, r3, x, y, w];
            break search;
          }
        }
      }
      if (tri) {
        const [rxy, ryw, rwx, x, y, w] = tri;
        const zxy = toZ(rxy.tree.value), zyw = toZ(ryw.tree.value), zwx = toZ(rwx.tree.value);
        const sum = zxy + zyw + zwx;
        const star = `★${++counter}`;
        const mk = (node: string, z: number, t: string): Res => ({ tree: { kind: 'leaf', id: `${star}-${node}`, tex: t, value: fromZ(z) }, n1: node, n2: star });
        const tx = `${K.sym}_{${nm(x)}}`, ty = `${K.sym}_{${nm(y)}}`, tw = `${K.sym}_{${nm(w)}}`;
        const ax = mk(x, (zxy * zwx) / sum, tx), ay = mk(y, (zxy * zyw) / sum, ty), aw = mk(w, (zyw * zwx) / sum, tw);
        usedDeltaY = true;
        list = [...list.filter((r) => r !== rxy && r !== ryw && r !== rwx), ax, ay, aw];
        const A = rxy.tree.tex, B = ryw.tree.tex, Cc = rwx.tree.tex;
        steps.push({
          title: `Delta → wye: $${A}$, $${B}$, $${Cc}$`,
          text:
            `Nothing is simply in series or parallel any more (this is a **bridge**). The three ${K.words} between nodes ${nm(x)}, ${nm(y)} and ${nm(w)} form a triangle (**Δ, delta**). Replace it with an equivalent star (**Y, wye**) that has a new centre point: ` +
            (kind === 'C'
              ? 'for capacitors, each star arm = (sum of the products of pairs) ÷ (the delta capacitor *opposite* that node).'
              : `each star arm = (product of the two delta ${K.words} touching that node) ÷ (sum of all three).`),
          math:
            kind === 'C'
              ? [
                  `${tx} = \\frac{${A}${B} + ${B}${Cc} + ${Cc}${A}}{${B}} = ${val(ax.tree.value)}`,
                  `${ty} = \\frac{${A}${B} + ${B}${Cc} + ${Cc}${A}}{${Cc}} = ${val(ay.tree.value)}`,
                  `${tw} = \\frac{${A}${B} + ${B}${Cc} + ${Cc}${A}}{${A}} = ${val(aw.tree.value)}`,
                ]
              : [
                  `${tx} = \\frac{${A}\\,${Cc}}{${A} + ${B} + ${Cc}} = \\frac{${fmtNum(rxy.tree.value)} \\times ${fmtNum(rwx.tree.value)}}{${fmtNum(rxy.tree.value + ryw.tree.value + rwx.tree.value)}} = ${val(ax.tree.value)}`,
                  `${ty} = \\frac{${A}\\,${B}}{${A} + ${B} + ${Cc}} = \\frac{${fmtNum(rxy.tree.value)} \\times ${fmtNum(ryw.tree.value)}}{${fmtNum(rxy.tree.value + ryw.tree.value + rwx.tree.value)}} = ${val(ay.tree.value)}`,
                  `${tw} = \\frac{${B}\\,${Cc}}{${A} + ${B} + ${Cc}} = \\frac{${fmtNum(ryw.tree.value)} \\times ${fmtNum(rwx.tree.value)}}{${fmtNum(rxy.tree.value + ryw.tree.value + rwx.tree.value)}} = ${val(aw.tree.value)}`,
                ],
          highlight: [...hl(rxy), ...hl(ryw), ...hl(rwx)],
          tip: 'After a delta-wye swap the circuit usually becomes plain series-parallel again.',
        });
        continue;
      }
    }
    break;
  }
  if (list.length === 1 && ((list[0].n1 === P && list[0].n2 === Q) || (list[0].n1 === Q && list[0].n2 === P))) {
    // a tree that went through a delta-wye swap can't be split back element by element
    return { steps, req: list[0].tree.value, tree: usedDeltaY ? null : list[0].tree, zeroCurrent: zero, deltaY: usedDeltaY };
  }
  return { steps, req: null, tree: null, zeroCurrent: zero, deltaY: usedDeltaY };
}

/** Passive network with all independent sources turned off (V -> short, I -> open). */
export function deactivate(net: Network, keep?: string): Network & { repOf: Record<string, string> } {
  const parent = new Map(net.nodes.map((n) => [n, n]));
  const find = (x: string): string => (parent.get(x) === x ? x : find(parent.get(x)!));
  for (const b of net.branches) if (b.type === 'V' && b.id !== keep) parent.set(find(b.n1), find(b.n2));
  // make sure the ref stays the representative of its group
  const refRoot = find(net.ref);
  const rep = (n: string) => (find(n) === refRoot ? net.ref : find(n));
  const nodes = [...new Set(net.nodes.map(rep))];
  const names: Record<string, string> = {};
  for (const n of nodes) {
    const members = net.nodes.filter((m) => rep(m) === n).map((m) => net.names[m]);
    names[n] = n === net.ref ? '0' : members.sort().join('=');
  }
  const branches = net.branches
    .filter((b) => b.type === 'R' || b.id === keep)
    .map((b) => ({ ...b, n1: rep(b.n1), n2: rep(b.n2) }));
  const repOf: Record<string, string> = Object.fromEntries(net.nodes.map((n) => [n, rep(n)]));
  return { nodes, ref: net.ref, names, branches, repOf };
}

export interface Flow {
  i: number;
  v: number;
}

/** Push the source current/voltage back down the reduction tree (divider rules) and explain it. */
export function expandTree(root: Tree, total: Flow, needed: Set<string> | 'all'): { steps: Step[]; flows: Map<Tree, Flow> } {
  const flows = new Map<Tree, Flow>();
  const steps: Step[] = [];
  const contains = (t: Tree): boolean => needed === 'all' || leafIds(t).some((id) => needed.has(id));
  const walk = (t: Tree, f: Flow) => {
    flows.set(t, f);
    if (t.kind === 'leaf' || !contains(t)) return;
    const { a, b } = t;
    if (t.kind === 'series') {
      const fa = { i: f.i, v: f.i * a.value }, fb = { i: f.i, v: f.i * b.value };
      steps.push({
        title: `Split $${t.tex}$ back into $${a.tex}$ + $${b.tex}$`,
        text: `In series the **current is the same** ($${texEng(f.i, 'A')}$), and each part gets $V = I R$ (voltage divider).`,
        math: [
          `V_{${a.tex}} = ${fmtNum(f.i)} \\times ${fmtNum(a.value)} = ${texEng(fa.v, 'V')}`,
          `V_{${b.tex}} = ${fmtNum(f.i)} \\times ${fmtNum(b.value)} = ${texEng(fb.v, 'V')}`,
        ],
        highlight: [...leafIds(a), ...leafIds(b)],
      });
      walk(a, fa);
      walk(b, fb);
    } else {
      const fa = { v: f.v, i: f.v / a.value }, fb = { v: f.v, i: f.v / b.value };
      steps.push({
        title: `Split $${t.tex}$ back into $${a.tex} \\parallel ${b.tex}$`,
        text: `In parallel the **voltage is the same** ($${texEng(f.v, 'V')}$) and the current divides. Current divider: the current in one branch = total × (the *other* resistance) ÷ (sum).`,
        math: [
          `I_{${a.tex}} = ${fmtNum(f.i)} \\times \\frac{${fmtNum(b.value)}}{${fmtNum(a.value)} + ${fmtNum(b.value)}} = ${texEng(fa.i, 'A')}`,
          `I_{${b.tex}} = ${fmtNum(f.i)} \\times \\frac{${fmtNum(a.value)}}{${fmtNum(a.value)} + ${fmtNum(b.value)}} = ${texEng(fb.i, 'A')}`,
        ],
        highlight: [...leafIds(a), ...leafIds(b)],
      });
      walk(a, fa);
      walk(b, fb);
    }
  };
  walk(root, total);
  return { steps, flows };
}

export function leafFlows(flows: Map<Tree, Flow>): Map<string, Flow> {
  const m = new Map<string, Flow>();
  for (const [t, f] of flows) if (t.kind === 'leaf') m.set(t.id, f);
  return m;
}
