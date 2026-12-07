import type { Circuit, Element } from '../model/types';
import { key, type Netlist } from '../model/netlist';
import { fmtNum, texEng } from '../model/units';
import { joinTerms, texLabel, type Eq } from './expr';
import { findMeshes, type PlanarResult } from './planar';
import { simplifyForDisplay, solveSystemSteps } from './system';
import { flowText } from './elementSteps';
import type { Answer, MeshOverlay, Step } from './types';
import type { Want } from './elementSteps';

interface MeshEdge {
  el: Element;
  forward: boolean; // traversed a -> b
  other: number | null; // mesh on the other side (null = outside)
}

export interface MeshModel {
  pr: PlanarResult;
  meshes: MeshEdge[][];
  overlays: MeshOverlay[];
}

export function buildMeshModel(circuit: Circuit): MeshModel | { error: string } {
  const pr = findMeshes(circuit);
  if (!pr.ok) return { error: pr.reason! };
  if (!pr.faces.length) return { error: 'No closed loops were found in the drawing, so there are no meshes.' };
  const byId = new Map(circuit.elements.map((e) => [e.id, e]));
  const meshes: MeshEdge[][] = pr.faces.map((f, mi) => {
    const list: MeshEdge[] = [];
    for (const h of f.halfEdges) {
      if (!h.edge.el) continue;
      const el = byId.get(h.edge.el)!;
      const [f0, f1] = pr.edgeFaces.get(h.edge.id)!;
      if (f0 === mi && f1 === mi) continue; // dangling piece inside the mesh: no net effect
      const other = f0 === mi ? f1 : f0;
      list.push({ el, forward: h.from === key(el.a), other });
    }
    // start the walk at a voltage source if there is one (textbook habit)
    const s = list.findIndex((e) => e.el.type === 'V');
    return s > 0 ? [...list.slice(s), ...list.slice(0, s)] : list;
  });
  const overlays = pr.faces.map((f, i) => ({
    name: `I_${i + 1}`,
    cx: f.cx,
    cy: f.cy,
    r: Math.max(0.35, Math.min(0.9, Math.sqrt(f.area) * 0.22)),
  }));
  return { pr, meshes, overlays };
}

export function meshUnknownCount(m: MeshModel): number {
  const cs = new Set<string>();
  m.meshes.forEach((list) => list.forEach((e) => e.el.type === 'I' && cs.add(e.el.id)));
  return Math.max(0, m.meshes.length - cs.size);
}

export interface MeshOut {
  steps: Step[];
  meshI: number[];
  iab: Record<string, number>; // element current a->b
}

export function meshSteps(model: MeshModel): MeshOut {
  const { meshes } = model;
  const steps: Step[] = [];
  const M = meshes.length;
  const T = (m: number) => `I_{${m + 1}}`;
  const vars = meshes.map((_, i) => `m${i}`);
  const tex: Record<string, string> = Object.fromEntries(vars.map((v, i) => [v, T(i)]));

  steps.push({
    title: 'Identify the meshes',
    text:
      `A **mesh** is a loop that has no other loop inside it (like the window panes of the drawing). This circuit has **${M} mesh${M > 1 ? 'es' : ''}**. ` +
      `We give each one a **clockwise** mesh current: ${meshes.map((_, i) => `$${T(i)}$`).join(', ')} (shown as circular arrows on the schematic).\n` +
      meshes.map((list, i) => `• Mesh ${i + 1} ($${T(i)}$): ${[...new Set(list.map((e) => e.el.label))].join(', ')}`).join('\n'),
    tip: 'Mesh analysis = write KVL (voltage drops around a closed loop add up to zero) for each mesh. A resistor shared by two meshes carries the difference of their currents.',
    highlight: [...new Set(meshes.flat().map((e) => e.el.id))],
  });

  // ---- current sources
  const parent = vars.map((_, i) => i);
  const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x])));
  const known: Record<number, number> = {};
  const csLines: string[] = [];
  const csCons: { p: number; q: number; val: number; el: Element }[] = [];
  const csIds: string[] = [];
  const seenCs = new Set<string>();
  meshes.forEach((list, p) => {
    for (const e of list) {
      if (e.el.type !== 'I' || seenCs.has(e.el.id)) continue;
      seenCs.add(e.el.id);
      csIds.push(e.el.id);
      // arrow points toward terminal a; mesh p walks a->b when forward
      const val = e.forward ? -e.el.value : e.el.value;
      if (e.other === null) {
        known[p] = val;
        csLines.push(`${T(p)} = ${fmtNum(val)}\\,\\text{A} \\quad (${texLabel(e.el.label)} \\text{ is only in mesh ${p + 1}${val < 0 ? ', arrow is anticlockwise' : ''}})`);
      } else {
        parent[find(p)] = find(e.other);
        csCons.push({ p, q: e.other, val, el: e.el });
      }
    }
  });
  // propagate known values through shared current sources
  let changed = true;
  while (changed) {
    changed = false;
    for (const c of csCons) {
      if (known[c.p] !== undefined && known[c.q] === undefined) {
        known[c.q] = known[c.p] - c.val;
        changed = true;
      } else if (known[c.q] !== undefined && known[c.p] === undefined) {
        known[c.p] = known[c.q] + c.val;
        changed = true;
      }
    }
  }
  const groups = new Map<number, number[]>();
  for (let i = 0; i < M; i++) groups.set(find(i), [...(groups.get(find(i)) ?? []), i]);
  const unknownGroups = [...groups.values()].filter((g) => g.every((m) => known[m] === undefined)).sort((a, b) => a[0] - b[0]);
  const superGroups = unknownGroups.filter((g) => g.length > 1);
  if (csIds.length) {
    const consLines = csCons.map((c) => `${T(c.p)} - ${T(c.q)} = ${fmtNum(c.val)} \\quad (${texLabel(c.el.label)})`);
    steps.push({
      title: 'Use the current sources',
      text:
        'A current source fixes the current in its branch. ' +
        (csLines.length ? 'If it sits on the outside edge of one mesh, that mesh current equals the source current (minus sign if the arrow is anticlockwise). ' : '') +
        (csCons.length
          ? 'If it is shared by two meshes, the difference of the two mesh currents equals the source current. We cannot write KVL through a current source (its voltage is unknown), so those two meshes are combined into a **supermesh**.'
          : ''),
      math: [...csLines, ...consLines],
      highlight: csIds,
    });
  }

  // ---- KVL equations
  const finalEqs: Eq[] = [];
  const unknownVars: string[] = [];
  let first = true;
  for (const g of unknownGroups) {
    const inG = new Set(g);
    const raw: string[] = [];
    const eq: Eq = { coef: {}, rhs: 0 };
    let cst = 0;
    const hl: string[] = [];
    for (const m of g) {
      unknownVars.push(vars[m]);
      for (const e of meshes[m]) {
        if (e.other !== null && inG.has(e.other)) continue; // inside the supermesh
        hl.push(e.el.id);
        if (e.el.type === 'R') {
          const R = e.el.value;
          eq.coef[vars[m]] = (eq.coef[vars[m]] ?? 0) + R;
          if (e.other === null) raw.push(`+ ${fmtNum(R)}${T(m)}`);
          else if (known[e.other] !== undefined) {
            cst -= R * known[e.other];
            const k = known[e.other];
            raw.push(`+ ${fmtNum(R)}(${T(m)} ${k < 0 ? '+' : '-'} ${fmtNum(Math.abs(k))})`);
          } else {
            eq.coef[vars[e.other]] = (eq.coef[vars[e.other]] ?? 0) - R;
            raw.push(`+ ${fmtNum(R)}(${T(m)} - ${T(e.other)})`);
          }
        } else if (e.el.type === 'V') {
          // walking + -> - is a drop
          const drop = e.forward ? e.el.value : -e.el.value;
          cst += drop;
          raw.push(drop < 0 ? `- ${fmtNum(-drop)}` : `+ ${fmtNum(drop)}`);
        }
      }
    }
    eq.rhs = -cst;
    const simplified = simplifyForDisplay(eq, vars, tex);
    const isSuper = g.length > 1;
    steps.push({
      title: isSuper ? `KVL around supermesh ${g.map((m) => m + 1).join('+')}` : `KVL around mesh ${g[0] + 1}`,
      text:
        (isSuper ? `Walk around the outside of meshes ${g.map((m) => m + 1).join(' and ')} together, skipping the shared current source. ` : '') +
        (first
          ? `Walk clockwise and add up the voltage **drops**; the total is zero. A resistor gives $R \\times$ (this mesh current − the neighbouring mesh current). A voltage source counts **+V** if we enter its + side first, and **−V** if we enter its − side first.`
          : 'Same rule: clockwise, sum of voltage drops = 0.'),
      math: [`${joinTerms(raw)} = 0`, ...simplified.lines],
      highlight: [...new Set(hl)],
    });
    first = false;
    finalEqs.push(simplified.eq);
  }
  // supermesh constraints
  for (const g of superGroups) {
    const inG = new Set(g);
    for (const c of csCons) if (inG.has(c.p)) finalEqs.push({ coef: { [vars[c.p]]: 1, [vars[c.q]]: -1 }, rhs: c.val });
  }
  // dedupe constraints from the same group pair (spanning tree enough)
  const vals: number[] = new Array(M).fill(0);
  for (const [m, x] of Object.entries(known)) vals[Number(m)] = x;
  if (unknownVars.length) {
    const used = trimToSquare(finalEqs, unknownVars);
    const solved = solveSystemSteps(used, unknownVars, tex, 'A');
    steps.push(...solved.steps);
    unknownVars.forEach((v) => (vals[Number(v.slice(1))] = solved.values[v]));
  }
  steps.push({
    title: 'Mesh currents',
    math: [vals.map((x, i) => `${T(i)} = ${texEng(x, 'A')}`).join(',\\quad ')],
    text: 'A negative mesh current just means it actually flows anticlockwise.',
  });

  // branch currents a->b
  const iab: Record<string, number> = {};
  meshes.forEach((list, m) => {
    for (const e of list) {
      if (iab[e.el.id] !== undefined) continue;
      const net = vals[m] - (e.other === null ? 0 : vals[e.other]);
      iab[e.el.id] = e.forward ? net : -net;
    }
  });
  return { steps, meshI: vals, iab };
}

/** Keep a full-rank square subset (drops duplicated supermesh constraints). */
function trimToSquare(eqs: Eq[], vars: string[]): Eq[] {
  const out: Eq[] = [];
  const rows: number[][] = [];
  for (const e of eqs) {
    const r = vars.map((v) => e.coef[v] ?? 0);
    const test = [...rows, r];
    if (rank(test) === test.length) {
      out.push(e);
      rows.push(r);
    }
    if (out.length === vars.length) break;
  }
  return out;
}

function rank(A: number[][]): number {
  const M = A.map((r) => [...r]);
  let rk = 0;
  const cols = M[0]?.length ?? 0;
  for (let c = 0; c < cols && rk < M.length; c++) {
    let p = rk;
    for (let r = rk; r < M.length; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-10) continue;
    [M[rk], M[p]] = [M[p], M[rk]];
    for (let r = rk + 1; r < M.length; r++) {
      const f = M[r][c] / M[rk][c];
      for (let k = c; k < cols; k++) M[r][k] -= f * M[rk][k];
    }
    rk++;
  }
  return rk;
}

/** Explain element quantities using mesh currents. */
export function elementFromMesh(
  netlist: Netlist,
  model: MeshModel,
  out: MeshOut,
  mnaVab: Record<string, number>,
  ids: string[],
  want: Want[],
): { steps: Step[]; answers: Answer[] } {
  const steps: Step[] = [];
  const answers: Answer[] = [];
  const net = netlist.network;
  const T = (m: number) => `I_{${m + 1}}`;
  for (const id of ids) {
    const b = net.branches.find((x) => x.id === id);
    if (!b) continue;
    // which meshes contain it?
    let p = -1, other: number | null = null, forward = true;
    model.meshes.forEach((list, m) => {
      const e = list.find((x) => x.el.id === id);
      if (e && p < 0) {
        p = m;
        other = e.other;
        forward = e.forward;
      }
    });
    const iab = out.iab[id] ?? 0;
    const math: string[] = [];
    let text: string;
    const iExpr = p < 0 ? '0' : other === null ? T(p) : `${T(p)} - ${T(other)}`;
    const iVal = p < 0 ? 0 : out.meshI[p] - (other === null ? 0 : out.meshI[other]);
    if (p < 0) text = `${b.label} is not part of any closed loop, so no current flows through it.`;
    else if (other === null) text = `${b.label} belongs only to mesh ${p + 1}, so its current is just $${T(p)}$ (clockwise in mesh ${p + 1}).`;
    else text = `${b.label} is shared by meshes ${p + 1} and ${(other as number) + 1}, so its current is the difference $${iExpr}$ (taking mesh ${p + 1}'s clockwise direction as positive).`;
    math.push(`I_{${b.label}} = ${iExpr} = ${texEng(iVal, 'A')}`);
    void forward;
    if (b.type === 'R') {
      const v = Math.abs(iab) * b.value;
      if (want.includes('voltage') || want.includes('power')) math.push(`V_{${b.label}} = I R = ${fmtNum(Math.abs(iab))} \\times ${fmtNum(b.value)} = ${texEng(v, 'V')}`);
      if (want.includes('power')) math.push(`P_{${b.label}} = I^2 R = ${texEng(iab * iab * b.value, 'W')}\\ \\text{(absorbed)}`);
      if (want.includes('current')) answers.push({ label: `I_{${b.label}}`, value: Math.abs(iab), unit: 'A', note: flowText(net, b, iab) });
      if (want.includes('voltage')) answers.push({ label: `V_{${b.label}}`, value: v, unit: 'V' });
      if (want.includes('power')) answers.push({ label: `P_{${b.label}}`, value: iab * iab * b.value, unit: 'W', note: 'absorbed' });
    } else if (b.type === 'V') {
      const outCur = -iab; // leaving + terminal
      const pd = b.value * outCur;
      if (want.includes('power')) math.push(`P_{${b.label}} = V I = ${fmtNum(b.value)} \\times ${fmtNum(outCur)} = ${texEng(pd, 'W')}\\ \\text{${pd >= 0 ? 'delivered' : 'absorbed'}}`);
      if (want.includes('current')) answers.push({ label: `I_{${b.label}}`, value: Math.abs(outCur), unit: 'A', note: outCur >= 0 ? 'leaves the + terminal' : 'enters the + terminal' });
      if (want.includes('voltage')) answers.push({ label: `V_{${b.label}}`, value: b.value, unit: 'V', note: 'fixed by the source' });
      if (want.includes('power')) answers.push({ label: `P_{${b.label}}`, value: Math.abs(pd), unit: 'W', note: pd >= 0 ? 'delivered' : 'absorbed' });
    } else {
      const vab = mnaVab[id];
      text += ' The voltage across a current source comes from KVL around a mesh that contains it (add up the other drops).';
      math.push(`V_{${b.label}} = ${texEng(vab, 'V')}\\ \\text{(arrow-head side relative to tail)}`);
      const pd = vab * b.value;
      if (want.includes('power')) math.push(`P_{${b.label}} = V I = ${texEng(pd, 'W')}\\ \\text{${pd >= 0 ? 'delivered' : 'absorbed'}}`);
      if (want.includes('current')) answers.push({ label: `I_{${b.label}}`, value: b.value, unit: 'A', note: 'fixed by the source' });
      if (want.includes('voltage')) answers.push({ label: `V_{${b.label}}`, value: Math.abs(vab), unit: 'V' });
      if (want.includes('power')) answers.push({ label: `P_{${b.label}}`, value: Math.abs(pd), unit: 'W', note: pd >= 0 ? 'delivered' : 'absorbed' });
    }
    steps.push({ title: `Find ${want.join(' & ')} for ${b.label}`, text, math, highlight: [id] });
  }
  return { steps, answers };
}
