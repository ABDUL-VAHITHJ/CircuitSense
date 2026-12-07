/**
 * Beginner methods for capacitors and inductors:
 *  - combine storage elements before a transient (C ∥ C, C in series, L in series, L ∥ L), the textbook
 *    "reduce to one C (or one L), then it's a plain RC / RL circuit" step;
 *  - capacitor networks driven by one battery: C_eq, total charge, then charge / voltage sharing and energy.
 */
import type { NetBranch, Network } from '../model/netlist';
import { fmtNum, texEng } from '../model/units';
import { texLabel } from './expr';
import type { GenResult } from './general';
import { reduceSP, type Tree } from './seriesParallel';
import type { Answer, Step } from './types';

/** How an original storage element relates to the merged element that now contains it. */
export interface StorageMap {
  root: string; // id of the merged branch in the reduced network
  kv: number; // v_original = kv · v_root (+ offset)
  ki: number; // i_original = ki · i_root (+ offset)
}

export interface StorageReduction {
  net: Network;
  steps: Step[];
  map: Map<string, StorageMap>; // only for elements that were merged
  merged: Map<string, string[]>; // merged id -> original ids
}

const same = (a: NetBranch, b: NetBranch) => (a.n1 === b.n1 && a.n2 === b.n2) || (a.n1 === b.n2 && a.n2 === b.n1);

export function reduceStorage(net: Network): StorageReduction {
  let branches = [...net.branches];
  const steps: Step[] = [];
  const map = new Map<string, StorageMap>();
  const members = new Map<string, string[]>(); // branch id -> original storage ids inside it
  const kids = (b: NetBranch) => members.get(b.id) ?? [b.id];
  const nm = (n: string) => (n === net.ref ? '0' : net.names[n]);
  let counter = 0;
  const lt = (b: NetBranch) => texLabel(b.label);
  const scaleKids = (b: NetBranch, root: string, fv: number, fi: number) => {
    for (const k of kids(b)) {
      const m = map.get(k) ?? { root: b.id, kv: 1, ki: 1 };
      map.set(k, { root, kv: m.kv * fv, ki: m.ki * fi });
    }
  };
  for (let guard = 0; guard < 100; guard++) {
    const stor = branches.filter((b) => b.type === 'C' || b.type === 'L');
    let done = false;
    // parallel pair of the same kind
    for (let i = 0; i < stor.length && !done; i++)
      for (let j = i + 1; j < stor.length && !done; j++) {
        const a = stor[i], b = stor[j];
        if (a.type !== b.type || !same(a, b) || a.n1 === a.n2) continue;
        const sb = b.n1 === a.n1 ? 1 : -1;
        const isC = a.type === 'C';
        const v = isC ? a.value + b.value : (a.value * b.value) / (a.value + b.value);
        const id = `__${a.type}eq${++counter}`;
        const label = `${a.type}eq${counter}`;
        const m: NetBranch = { id, label, type: a.type, value: v, n1: a.n1, n2: a.n2 };
        if (isC) {
          scaleKids(a, id, 1, a.value / v);
          scaleKids(b, id, sb, (sb * b.value) / v);
        } else {
          scaleKids(a, id, 1, v / a.value);
          scaleKids(b, id, sb, (sb * v) / b.value);
        }
        members.set(id, [...kids(a), ...kids(b)]);
        branches = [...branches.filter((x) => x !== a && x !== b), m];
        steps.push({
          title: `Combine ${a.label} ∥ ${b.label}`,
          text: isC
            ? `${a.label} and ${b.label} both connect node ${nm(a.n1)} to node ${nm(a.n2)}: capacitors in **parallel add**.`
            : `${a.label} and ${b.label} both connect node ${nm(a.n1)} to node ${nm(a.n2)}: inductors in parallel combine like resistors in parallel.`,
          math: [isC ? `C_{eq${counter}} = ${lt(a)} + ${lt(b)} = ${texEng(a.value, 'F')} + ${texEng(b.value, 'F')} = ${texEng(v, 'F')}` : `L_{eq${counter}} = \\frac{${lt(a)}\\,${lt(b)}}{${lt(a)} + ${lt(b)}} = ${texEng(v, 'H')}`],
          highlight: [...kids(a), ...kids(b)],
        });
        done = true;
      }
    if (done) continue;
    // series pair through a node that only these two touch
    for (const n of net.nodes) {
      if (n === net.ref) continue;
      const touching = branches.filter((b) => [b.n1, b.n2, b.n3, b.n4].includes(n));
      if (touching.length !== 2) continue;
      const [a, b] = touching;
      if (a.type !== b.type || (a.type !== 'C' && a.type !== 'L') || a.n3 || b.n3) continue;
      const endA = a.n1 === n ? a.n2 : a.n1, endB = b.n1 === n ? b.n2 : b.n1;
      if (endA === n || endB === n) continue;
      const sa = a.n1 === endA ? 1 : -1, sb = b.n1 === n ? 1 : -1;
      const isC = a.type === 'C';
      const v = isC ? (a.value * b.value) / (a.value + b.value) : a.value + b.value;
      const id = `__${a.type}eq${++counter}`;
      const label = `${a.type}eq${counter}`;
      const m: NetBranch = { id, label, type: a.type, value: v, n1: endA, n2: endB };
      if (isC) {
        scaleKids(a, id, (sa * v) / a.value, sa);
        scaleKids(b, id, (sb * v) / b.value, sb);
      } else {
        scaleKids(a, id, (sa * a.value) / v, sa);
        scaleKids(b, id, (sb * b.value) / v, sb);
      }
      members.set(id, [...kids(a), ...kids(b)]);
      branches = [...branches.filter((x) => x !== a && x !== b), m];
      steps.push({
        title: `Combine ${a.label} and ${b.label} in series`,
        text: isC
          ? `Node ${nm(n)} only joins ${a.label} and ${b.label}, so they carry the same current (and gain the same charge): they are in **series**. Capacitors in series combine like resistors in parallel.`
          : `Node ${nm(n)} only joins ${a.label} and ${b.label}, so the same current flows through both: inductors in **series add**.`,
        math: [isC ? `C_{eq${counter}} = \\frac{${lt(a)}\\,${lt(b)}}{${lt(a)} + ${lt(b)}} = \\frac{${fmtNum(a.value)} \\times ${fmtNum(b.value)}}{${fmtNum(a.value)} + ${fmtNum(b.value)}} = ${texEng(v, 'F')}` : `L_{eq${counter}} = ${lt(a)} + ${lt(b)} = ${texEng(a.value, 'H')} + ${texEng(b.value, 'H')} = ${texEng(v, 'H')}`],
        highlight: [...kids(a), ...kids(b)],
      });
      done = true;
      break;
    }
    if (!done) break;
  }
  const used = new Set(branches.flatMap((b) => [b.n1, b.n2, b.n3, b.n4].filter(Boolean) as string[]));
  used.add(net.ref);
  return { net: { ...net, nodes: net.nodes.filter((n) => used.has(n)), branches }, steps, map, merged: members };
}

/** Current entering the merged storage group `id` at its n1 terminal, read from a solution of the original network. */
export function groupCurrent(orig: Network, red: StorageReduction, id: string, r: GenResult): number {
  const m = red.net.branches.find((b) => b.id === id)!;
  const inside = new Set(red.merged.get(id) ?? [id]);
  let s = 0;
  for (const b of orig.branches) {
    if (!inside.has(b.id)) continue;
    if (b.n1 === m.n1) s += r.i[b.id].re;
    else if (b.n2 === m.n1) s -= r.i[b.id].re;
  }
  return s;
}

/* ---------------------------------------------------------------- capacitor networks (one battery) */

export interface CapNetworkOut {
  steps: Step[];
  answers: Answer[];
}

/**
 * A battery and capacitors only: the classic "find the charge and voltage on each capacitor" problem.
 * Returns null when the capacitors don't reduce to one C_eq by series/parallel steps.
 */
export function capNetworkSteps(net: Network, full: GenResult, targetIds: string[] | 'all', want: ('current' | 'voltage' | 'power')[]): CapNetworkOut | null {
  const src = net.branches.filter((b) => b.type !== 'C');
  if (src.length !== 1 || src[0].type !== 'V') return null;
  const s = src[0];
  const caps = net.branches.filter((b) => b.type === 'C');
  const sp = reduceSP(caps, s.n1, s.n2, net.names, { kind: 'C' });
  if (sp.req === null || !sp.tree || !(sp.req > 0) || !isFinite(sp.req)) return null;
  const nm = (n: string) => (n === net.ref ? '0' : net.names[n]);
  const steps: Step[] = [];
  const V = s.value;
  steps.push({
    title: 'Plan',
    text:
      `Only capacitors and one battery (${s.label}). Once charged (DC steady state) no current flows, and each capacitor stores a charge $Q = C\\,V$. The textbook way:\n` +
      '1. Combine the capacitors into one equivalent $C_{eq}$ (in **parallel they add**; in **series** they combine like resistors in parallel).\n' +
      `2. The battery charges $C_{eq}$: $Q = C_{eq}\\,V$.\n` +
      '3. Work back: capacitors in **series carry the same charge** ($V = Q/C$ for each); capacitors in **parallel share the same voltage** ($Q = C\\,V$ for each).',
    highlight: [s.id],
    tip: 'Smaller capacitors in series take the larger share of the voltage.',
  });
  steps.push(...sp.steps);
  const Q = sp.req * V;
  steps.push({
    title: 'Total charge from the battery',
    text: `The battery sees a single capacitor $C_{eq} = ${texEng(sp.req, 'F')}$.`,
    math: [`Q = C_{eq}\\,V = ${texEng(sp.req, 'F')} \\times ${fmtNum(V)}\\,\\text{V} = ${texEng(Q, 'C')}`, `W_{total} = \\tfrac12 C_{eq} V^2 = ${texEng(0.5 * sp.req * V * V, 'J')}`],
    highlight: [s.id],
  });
  // walk back down the tree
  const flows = new Map<Tree, { q: number; v: number }>();
  const need = (t: Tree): boolean => targetIds === 'all' || leaves(t).some((id) => targetIds.includes(id));
  const walk = (t: Tree, f: { q: number; v: number }) => {
    flows.set(t, f);
    if (t.kind === 'leaf' || !need(t)) return;
    const { a, b } = t;
    if (t.kind === 'series') {
      const fa = { q: f.q, v: f.q / a.value }, fb = { q: f.q, v: f.q / b.value };
      steps.push({
        title: `Split $${t.tex}$ into $${a.tex}$ and $${b.tex}$ (series)`,
        text: `In series both carry the **same charge** $Q = ${texEng(f.q, 'C')}$; each voltage is $V = Q/C$.`,
        math: [`V_{${a.tex}} = \\frac{${texEng(f.q, 'C')}}{${texEng(a.value, 'F')}} = ${texEng(fa.v, 'V')}`, `V_{${b.tex}} = \\frac{${texEng(f.q, 'C')}}{${texEng(b.value, 'F')}} = ${texEng(fb.v, 'V')}`],
        highlight: [...leaves(a), ...leaves(b)],
      });
      walk(a, fa);
      walk(b, fb);
    } else {
      const fa = { v: f.v, q: f.v * a.value }, fb = { v: f.v, q: f.v * b.value };
      steps.push({
        title: `Split $${t.tex}$ into $${a.tex}$ and $${b.tex}$ (parallel)`,
        text: `In parallel both have the **same voltage** $V = ${texEng(f.v, 'V')}$; each charge is $Q = C\\,V$.`,
        math: [`Q_{${a.tex}} = ${texEng(a.value, 'F')} \\times ${fmtNum(f.v)} = ${texEng(fa.q, 'C')}`, `Q_{${b.tex}} = ${texEng(b.value, 'F')} \\times ${fmtNum(f.v)} = ${texEng(fb.q, 'C')}`],
        highlight: [...leaves(a), ...leaves(b)],
      });
      walk(a, fa);
      walk(b, fb);
    }
  };
  walk(sp.tree, { q: Q, v: V });
  const leafFlow = new Map<string, { q: number; v: number }>();
  for (const [t, f] of flows) if (t.kind === 'leaf') leafFlow.set(t.id, f);
  const answers: Answer[] = [];
  const list = targetIds === 'all' ? caps.map((c) => c.id) : targetIds;
  const lines: string[] = [];
  for (const id of list) {
    const c = net.branches.find((b) => b.id === id);
    if (!c) continue;
    if (c.type !== 'C') {
      // the battery: it delivers the total charge
      if (want.includes('current')) answers.push({ label: `I_{${c.label}}`, value: 0, unit: 'A', note: 'no current once the capacitors are charged' });
      if (want.includes('voltage')) answers.push({ label: `V_{${c.label}}`, value: Math.abs(c.value), unit: 'V' });
      continue;
    }
    const f = leafFlow.get(id) ?? { q: 0, v: 0 };
    const vab = full.vab[id].re;
    const v = Math.abs(vab);
    const q = c.value * v;
    const w = 0.5 * c.value * v * v;
    lines.push(`${c.label}:\\ V = ${texEng(v, 'V')},\\ Q = C V = ${texEng(q, 'C')},\\ W = \\tfrac12 C V^2 = ${texEng(w, 'J')}`);
    if (Math.abs(Math.abs(f.v) - v) > 1e-6 * Math.max(1, v)) continue; // safety: tree and exact solve disagree -> keep exact numbers
    const side = Math.abs(vab) < 1e-12 ? undefined : `node ${nm(vab > 0 ? c.n1 : c.n2)} is the + plate`;
    if (want.includes('voltage') || targetIds === 'all') answers.push({ label: `V_{${c.label}}`, value: v, unit: 'V', note: side });
    if (want.includes('current')) answers.push({ label: `I_{${c.label}}`, value: 0, unit: 'A', note: 'no current in DC steady state (the capacitor is fully charged)' });
    answers.push({ label: `Q_{${c.label}}`, value: q, unit: 'C', note: 'charge on each plate' });
    if (want.includes('power') || targetIds !== 'all') answers.push({ label: `W_{${c.label}}`, value: w, unit: 'J', note: 'energy stored' });
  }
  if (lines.length) steps.push({ title: 'Charge and energy on each capacitor', text: 'For every capacitor: $Q = C\\,V$ and the stored energy $W = \\tfrac12 C V^2$.', math: lines, kind: 'answer', highlight: list });
  return { steps, answers: targetIds === 'all' ? [] : answers };
}

const leaves = (t: Tree): string[] => (t.kind === 'leaf' ? [t.id] : [...leaves(t.a), ...leaves(t.b)]);
