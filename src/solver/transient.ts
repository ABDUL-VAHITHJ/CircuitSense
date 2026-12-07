/**
 * Transient analysis (classical method + state equations) for switching circuits and step inputs.
 * First order (RC / RL): initial value, final value, time constant.
 * Second order (RLC, two capacitors…): characteristic equation, damping, constants from y(0+) and y'(0+).
 * Any order: exact state-space simulation for the plot.
 */
import type { NetBranch, Netlist, Network } from '../model/netlist';
import type { AnalysisSettings, Target } from '../model/types';
import { fmtEng, fmtNum, texEng } from '../model/units';
import { solveLinear } from './linalg';
import { GenError, generalNodalSteps, solveGeneral, type GenOpts, type GenResult } from './general';
import type { Answer, Figure, Solution, Step } from './types';
import { groupCurrent, reduceStorage } from './storage';

interface StateVar {
  key: string; // element id, or id#1 / id#2 for coupled coils
  b: NetBranch;
  kind: 'vC' | 'iL';
  tex: string;
}

const isStorage = (b: NetBranch) => b.type === 'C' || b.type === 'L' || (b.type === 'XF' && b.el?.xmode === 'coupled');

function stateVars(net: Network): StateVar[] {
  const out: StateVar[] = [];
  for (const b of net.branches) {
    if (b.type === 'C') out.push({ key: b.id, b, kind: 'vC', tex: `v_{${b.label}}` });
    if (b.type === 'L') out.push({ key: b.id, b, kind: 'iL', tex: `i_{${b.label}}` });
    if (b.type === 'XF' && b.el?.xmode === 'coupled') {
      out.push({ key: b.id + '#1', b, kind: 'iL', tex: `i_{1,${b.label}}` });
      out.push({ key: b.id + '#2', b, kind: 'iL', tex: `i_{2,${b.label}}` });
    }
  }
  return out;
}

/** Read a state variable from a DC (or state) solution. */
function readState(s: StateVar, r: GenResult): number {
  if (s.kind === 'vC') return r.vab[s.b.id].re;
  if (s.key.endsWith('#2')) return r.i2[s.b.id].re;
  return r.i[s.b.id].re;
}

type Quantity = { id: string; what: 'current' | 'voltage'; label: string; unit: 'A' | 'V' };

const readQ = (q: Quantity, r: GenResult) => (q.what === 'current' ? r.i[q.id]?.re ?? 0 : r.vab[q.id]?.re ?? 0);

/** Plain-text number for formulas shown outside KaTeX. */
const pn = (x: number) => String(Number(x.toPrecision(4)));

export function analyzeTransient(netlist: Netlist, target: Target, settings: AnalysisSettings): { solution?: Solution; error?: string } {
  void settings;
  const net = netlist.network;
  const warnings = netlist.issues.filter((i) => i.level === 'warning').map((i) => i.text);
  const nm = (n: string) => (n === net.ref ? '0' : net.names[n]);
  // textbook first move: combine capacitors / inductors that are simply in series or parallel
  const red = reduceStorage(net);
  const rnet = red.net;
  const xs = stateVars(rnet);
  if (!stateVars(net).length) return { error: 'Transient analysis needs at least one capacitor or inductor. Add one, or use DC analysis.' };
  if (net.branches.some((b) => b.type === 'D')) return { error: 'Diodes are not supported in transient analysis yet (they switch on and off during the response). Use DC analysis for diode circuits.' };
  if (net.branches.some((b) => b.type === 'XF' && (b.el?.xmode ?? 'ideal') === 'ideal'))
    return { error: 'An ideal transformer has no stored energy, so it cannot be used in transient analysis. Switch it to coupled coils (L1, L2, M) instead.' };
  const notes: string[] = [];
  const switching = net.branches.filter((b) => b.type === 'SW' && !!(b.el?.before ?? b.el?.closed) !== !!b.el?.closed);
  const steps0 = net.branches.filter((b) => (b.type === 'V' || b.type === 'I') && b.el?.step);
  if (net.branches.some((b) => (b.type === 'V' || b.type === 'I') && (b.el?.phase || b.el?.freq))) notes.push('Sources are treated as constant (DC) values in transient analysis; their AC phase/frequency settings are ignored.');
  if (!switching.length && !steps0.length)
    notes.push('Nothing changes at t = 0 (no switch moves and no step source). To see a response, set a switch to change position at t = 0, or tick "turns on at t = 0" on a source.');

  // quantity of interest
  let q: Quantity;
  const el = target.kind === 'current' || target.kind === 'voltage' || target.kind === 'power' ? net.branches.find((b) => b.id === target.el) : undefined;
  if (el && el.type !== 'OA' && el.type !== 'XF') q = { id: el.id, what: target.kind === 'voltage' ? 'voltage' : 'current', label: el.label, unit: target.kind === 'voltage' ? 'V' : 'A' };
  else {
    const s0 = stateVars(net)[0];
    q = { id: s0.b.id, what: s0.kind === 'vC' ? 'voltage' : 'current', label: s0.b.label, unit: s0.kind === 'vC' ? 'V' : 'A' };
    if (target.kind !== 'all') notes.push(`Showing the ${q.what} of ${q.label} (pick the current or voltage of a two-terminal element to see another quantity).`);
  }
  const qMap = red.map.get(q.id);
  const qSym = `${q.what === 'current' ? 'i' : 'v'}_{${q.label}}`;
  const qPlain = `${q.what === 'current' ? 'i' : 'v'}_${q.label}`;

  const steps: Step[] = [];
  const answers: Answer[] = [];
  const combineStep: Step | null = red.steps.length
    ? {
        title: 'Combine the storage elements first',
        text: `Some capacitors/inductors are simply in series or parallel, so they act like one element. Combining them first turns the circuit into a plain ${xs.length === 1 ? (xs[0].kind === 'vC' ? 'RC' : 'RL') : xs.length === 2 ? 'second-order' : 'smaller'} circuit (details inside).`,
        sub: red.steps,
        math: rnet.branches.filter((b) => b.id.startsWith('__')).map((b) => `${b.type === 'C' ? 'C' : 'L'}_{${b.label.slice(1)}} = ${texEng(b.value, b.type === 'C' ? 'F' : 'H')}`),
        highlight: [...red.map.keys()],
      }
    : null;
  steps.push({
    title: 'Plan (classical method)',
    text:
      `Capacitor voltages and inductor currents cannot jump, so we (1) find them just before the switching from the **t < 0** DC circuit, (2) carry them over to **t = 0⁺**, (3) find the **final** DC values as $t \\to \\infty$, (4) find how fast the circuit moves between them (time constant or characteristic roots), and (5) write $${qSym}(t)$.` +
      (switching.length ? `\nSwitching at t = 0: ${switching.map((s) => `${s.label} ${s.el?.closed ? 'closes' : 'opens'}`).join(', ')}.` : '') +
      (steps0.length ? `\nStep sources (0 for t < 0): ${steps0.map((s) => s.label).join(', ')}.` : ''),
    highlight: [...switching, ...steps0].map((b) => b.id),
    tip: 'In DC steady state a capacitor is an open circuit and an inductor is a short circuit.',
  });
  if (combineStep) steps.push(combineStep);

  // 1) t < 0
  let x0: number[];
  let yMinus = 0;
  try {
    const pre = generalNodalSteps(net, { mode: 'dc', phase: 'pre' }, { intro: 'For t < 0 the circuit has been in this state for a long time (DC steady state), with the switches in their **before** positions.' });
    x0 = xs.map((s) => (s.b.id.startsWith('__') ? (s.kind === 'vC' ? pre.res.v[s.b.n1].re - pre.res.v[s.b.n2].re : groupCurrent(net, red, s.b.id, pre.res)) : readState(s, pre.res)));
    yMinus = readQ(q, pre.res);
    steps.push({
      title: 'Step 1: Before switching (t < 0)',
      text: 'Solve the DC circuit with capacitors open and inductors shorted (details inside) and read the stored values.',
      sub: pre.steps,
      math: xs.map((s, k) => `${s.tex}(0^-) = ${texEng(x0[k], s.kind === 'vC' ? 'V' : 'A')}`),
      highlight: xs.map((s) => s.b.id),
    });
  } catch (e) {
    if (!(e instanceof GenError)) throw e;
    x0 = xs.map(() => 0);
    steps.push({ title: 'Step 1: Before switching (t < 0)', text: `The t < 0 circuit cannot be solved on its own (${e.message.split('.')[0].toLowerCase()}), so the storage elements are taken as **initially uncharged**.`, math: xs.map((s) => `${s.tex}(0^-) = 0`) });
  }

  // 2) continuity
  steps.push({
    title: 'Step 2: Continuity at t = 0',
    text: 'The energy in a capacitor ($\\tfrac12 Cv^2$) and an inductor ($\\tfrac12 Li^2$) cannot change instantly, so:',
    math: xs.map((s, k) => `${s.tex}(0^+) = ${s.tex}(0^-) = ${texEng(x0[k], s.kind === 'vC' ? 'V' : 'A')}`),
  });

  // state equations: dx/dt = A x + b
  const n = xs.length;
  const states = (x: number[]) => Object.fromEntries(xs.map((s, k) => [s.key, x[k]]));
  const offSrc: GenOpts['source'] = (b) => (b.type === 'V' || b.type === 'I' ? { re: 0, im: 0 } : undefined);
  const solveAt = (x: number[], off: boolean): GenResult => solveGeneral(rnet, { mode: 'state', phase: 'post', states: states(x), source: off ? offSrc : undefined });
  const deriv = (r: GenResult): number[] => {
    const d: number[] = [];
    const done = new Set<string>();
    for (const s of xs) {
      if (done.has(s.key)) continue;
      if (s.kind === 'vC') d.push(r.i[s.b.id].re / s.b.value);
      else if (s.b.type === 'L') d.push(r.vab[s.b.id].re / s.b.value);
      else {
        // coupled coils: [v1; v2] = [[L1, M], [M, L2]] d/dt [i1; i2]
        const L1 = s.b.value, L2 = s.b.el?.L2 ?? 0, M = s.b.el?.M ?? 0;
        const det = L1 * L2 - M * M;
        const v1 = r.vab[s.b.id].re, v2 = r.v2[s.b.id].re;
        if (Math.abs(det) < 1e-18) throw new GenError(`${s.b.label}: perfectly coupled coils (k = 1) cannot be simulated with independent currents.`);
        d.push((L2 * v1 - M * v2) / det, (-M * v1 + L1 * v2) / det);
        done.add(s.b.id + '#2');
      }
      done.add(s.key);
    }
    return d;
  };
  let A: number[][], bvec: number[];
  try {
    bvec = deriv(solveAt(new Array(n).fill(0), false));
    A = Array.from({ length: n }, () => new Array(n).fill(0));
    for (let k = 0; k < n; k++) {
      const e = new Array(n).fill(0);
      e[k] = 1;
      const col = deriv(solveAt(e, true));
      for (let i = 0; i < n; i++) A[i][k] = col[i];
    }
  } catch (e) {
    if (e instanceof GenError) return { error: `After t = 0: ${e.message}` };
    throw e;
  }
  // output map y = y0 + c·x (a part merged into C_eq / L_eq is read through its share of the combined element)
  const rootIdx = qMap ? xs.findIndex((s) => s.b.id === qMap.root) : -1;
  const postLin = (r: GenResult): number => {
    if (!qMap) return readQ(q, r);
    return q.what === 'voltage' ? qMap.kv * (r.vab[qMap.root]?.re ?? 0) : qMap.ki * (r.i[qMap.root]?.re ?? 0);
  };
  let qOffset = 0;
  if (qMap && rootIdx >= 0) {
    const rb = xs[rootIdx];
    // value of the combined element just before switching (same circuit, t < 0)
    const rootPre = q.what === 'voltage' ? (rb.kind === 'vC' ? x0[rootIdx] : 0) : rb.kind === 'iL' ? x0[rootIdx] : 0;
    qOffset = yMinus - (q.what === 'voltage' ? qMap.kv : qMap.ki) * rootPre;
  }
  const yAt = (x: number[]) => postLin(solveAt(x, false)) + qOffset;
  const cvec = xs.map((_, k) => {
    const e = new Array(n).fill(0);
    e[k] = 1;
    return postLin(solveAt(e, true));
  });

  // 3) final values
  let xInf: number[] | null = null;
  try {
    xInf = solveLinear(A, bvec.map((v) => -v));
  } catch {
    xInf = null;
  }
  const y0p = yAt(x0);
  const yInf = xInf ? yAt(xInf) : NaN;
  if (xInf) {
    let sub: Step[] | undefined;
    try {
      sub = generalNodalSteps(net, { mode: 'dc', phase: 'post' }, { intro: 'Long after switching (t → ∞) everything settles to DC again, with the switches in their **after** positions.' }).steps;
    } catch {
      sub = undefined;
    }
    steps.push({
      title: 'Step 3: Final values (t → ∞)',
      text: 'Solve the DC circuit after switching (capacitors open, inductors shorted).',
      sub,
      math: [...xs.map((s, k) => `${s.tex}(\\infty) = ${texEng(xInf![k], s.kind === 'vC' ? 'V' : 'A')}`), `${qSym}(\\infty) = ${texEng(yInf, q.unit)}`],
    });
  } else {
    steps.push({ title: 'Step 3: Final values', text: 'This circuit never settles to a DC state (for example a capacitor charged by a current source with no resistor across it, or an LC loop with no resistance). The plot shows the exact response.', kind: 'info' });
  }

  // the value right after switching
  if (Math.abs(y0p - yMinus) > 1e-9 * Math.max(1, Math.abs(y0p)) || !xs.some((s) => s.b.id === q.id))
    steps.push({
      title: `Value of $${qSym}$ just after switching`,
      text: `${xs.some((s) => s.b.id === q.id && ((s.kind === 'vC' && q.what === 'voltage') || (s.kind === 'iL' && q.what === 'current'))) ? 'This is the state variable itself.' : `Other quantities **can** jump. At t = 0⁺ replace each capacitor by a voltage source equal to its voltage and each inductor by a current source equal to its current, then solve that resistive circuit.`}`,
      math: [`${qSym}(0^-) = ${texEng(yMinus, q.unit)},\\qquad ${qSym}(0^+) = ${texEng(y0p, q.unit)}`],
      highlight: [q.id],
    });

  // 4) dynamics
  const tr = n === 2 ? A[0][0] + A[1][1] : 0;
  const det2 = n === 2 ? A[0][0] * A[1][1] - A[0][1] * A[1][0] : 0;
  let tEnd = 1;
  let exprTex = '';
  let exprPlain = '';
  let dyn: Answer[] = [];
  const dy0 = cvec.reduce((s, c, k) => s + c * (A[k].reduce((t, a, j) => t + a * x0[j], 0) + bvec[k]), 0);
  if (n === 1) {
    const lam = A[0][0];
    const s = xs[0];
    if (lam < 0) {
      const tau = -1 / lam;
      tEnd = 6 * tau;
      const rth = s.kind === 'vC' ? tau / s.b.value : s.b.value / tau;
      const test: NetBranch = { id: '__test', label: 'Itest', type: 'I', value: 1, n1: s.b.n1, n2: s.b.n2 };
      let sub: Step[] | undefined;
      try {
        sub = generalNodalSteps({ ...rnet, branches: rnet.branches.filter((b) => b.id !== s.b.id) }, { mode: 'dc', phase: 'post', source: (b) => (b.type === 'V' || b.type === 'I') && !b.id.startsWith('__') ? { re: 0, im: 0 } : undefined, extra: [test] }, { intro: `Remove ${s.b.label}, turn off the independent sources and push a 1 A test current into its terminals.` }).steps;
      } catch {
        sub = undefined;
      }
      steps.push({
        title: 'Step 4: Time constant τ',
        text: `Find the Thevenin resistance seen by ${s.b.label} (sources off, switches in their after positions), then ${s.kind === 'vC' ? '$\\tau = R_{th} C$' : '$\\tau = L / R_{th}$'}.`,
        sub,
        math: [`R_{th} = ${texEng(rth, 'Ω')}`, s.kind === 'vC' ? `\\tau = R_{th} C = ${fmtNum(rth)} \\times ${fmtNum(s.b.value)} = ${texEng(tau, 's')}` : `\\tau = \\frac{L}{R_{th}} = \\frac{${fmtNum(s.b.value)}}{${fmtNum(rth)}} = ${texEng(tau, 's')}`],
        highlight: [s.b.id],
        tip: 'After 5τ the response is within 1 % of its final value.',
      });
      const zeroInf = Math.abs(yInf) < 1e-12 * Math.max(1, Math.abs(y0p));
      exprTex = zeroInf
        ? `${qSym}(t) = ${fmtNum(y0p)}\\,e^{-t/${fmtNum(tau)}}`
        : `${qSym}(t) = ${fmtNum(yInf)} ${y0p - yInf < 0 ? '-' : '+'} ${fmtNum(Math.abs(y0p - yInf))}\\,e^{-t/${fmtNum(tau)}}`;
      exprPlain = zeroInf
        ? `${pn(y0p)}·e^(−t/${pn(tau)}) ${q.unit}`
        : `${pn(yInf)} ${y0p - yInf < 0 ? '−' : '+'} ${pn(Math.abs(y0p - yInf))}·e^(−t/${pn(tau)}) ${q.unit}`;
      steps.push({
        title: 'Step 5: Complete response',
        text: 'Every first-order response has the same shape: start at the initial value and move exponentially toward the final value.',
        math: [`${qSym}(t) = ${qSym}(\\infty) + [${qSym}(0^+) - ${qSym}(\\infty)]\\,e^{-t/\\tau}`, `${exprTex}\\ \\text{${q.unit}},\\quad t \\ge 0`],
        kind: 'answer',
        highlight: [q.id],
      });
      dyn = [{ label: '\\tau', value: tau, unit: 's' }, { label: 'R_{th}', value: rth, unit: 'Ω' }];
    } else {
      tEnd = 1;
      steps.push({ title: 'Step 4: No decay', text: 'The state equation has no damping (the storage element sees no resistance), so the value changes linearly or stays constant.', math: [`\\frac{d${xs[0].tex}}{dt} = ${fmtNum(lam)}\\,${xs[0].tex} + ${fmtNum(bvec[0])}`] });
    }
  } else if (n === 2) {
    const alpha = -tr / 2;
    const w0sq = det2;
    const disc = alpha * alpha - w0sq;
    const stateTex = `\\frac{d}{dt}\\begin{bmatrix} ${xs[0].tex} \\\\ ${xs[1].tex} \\end{bmatrix} = \\begin{bmatrix} ${fmtNum(A[0][0])} & ${fmtNum(A[0][1])} \\\\ ${fmtNum(A[1][0])} & ${fmtNum(A[1][1])} \\end{bmatrix}\\begin{bmatrix} ${xs[0].tex} \\\\ ${xs[1].tex} \\end{bmatrix} + \\begin{bmatrix} ${fmtNum(bvec[0])} \\\\ ${fmtNum(bvec[1])} \\end{bmatrix}`;
    steps.push({
      title: 'Step 4: Characteristic equation',
      text:
        'Two storage elements give a **second-order** circuit. Writing KCL/KVL with $i_C = C\\,dv_C/dt$ and $v_L = L\\,di_L/dt$ gives the state equations; their characteristic equation is $s^2 + 2\\alpha s + \\omega_0^2 = 0$.' +
        '\nFor a series RLC: $\\alpha = R/2L$; for a parallel RLC: $\\alpha = 1/2RC$; in both $\\omega_0 = 1/\\sqrt{LC}$.',
      math: [stateTex, `s^2 + ${fmtNum(2 * alpha)}s + ${fmtNum(w0sq)} = 0`, `\\alpha = ${fmtNum(alpha)}\\,\\text{s}^{-1},\\qquad \\omega_0 = ${fmtNum(Math.sqrt(Math.max(0, w0sq)))}\\,\\text{rad/s}`],
    });
    const D = y0p - (isFinite(yInf) ? yInf : 0);
    const yi = isFinite(yInf) ? yInf : 0;
    if (w0sq <= 0 || alpha < 0) {
      tEnd = 1;
      steps.push({ title: 'Unstable / undamped case', text: 'This circuit does not settle (a root is zero or positive). The plot shows the exact response.', kind: 'info' });
    } else if (disc > 1e-9 * w0sq) {
      const r = Math.sqrt(disc);
      const s1 = -alpha + r, s2 = -alpha - r;
      const A2 = (dy0 - s1 * D) / (s2 - s1), A1 = D - A2;
      tEnd = 6 / Math.abs(s1);
      exprTex = `${qSym}(t) = ${fmtNum(yi)} ${A1 < 0 ? '-' : '+'} ${fmtNum(Math.abs(A1))}e^{${fmtNum(s1)}t} ${A2 < 0 ? '-' : '+'} ${fmtNum(Math.abs(A2))}e^{${fmtNum(s2)}t}`;
      exprPlain = `${pn(yi)} ${A1 < 0 ? '−' : '+'} ${pn(Math.abs(A1))}·e^(${pn(s1)}t) ${A2 < 0 ? '−' : '+'} ${pn(Math.abs(A2))}·e^(${pn(s2)}t) ${q.unit}`;
      steps.push({
        title: 'Step 5: Overdamped ($\\alpha > \\omega_0$)',
        text: 'Two different real roots, so the response is a sum of two decaying exponentials. Find $A_1, A_2$ from $y(0^+)$ and $dy/dt(0^+)$.',
        math: [`s_{1,2} = -\\alpha \\pm \\sqrt{\\alpha^2 - \\omega_0^2} = ${fmtNum(s1)},\\ ${fmtNum(s2)}`, `${qSym}(0^+) = ${fmtNum(y0p)},\\quad \\frac{d${qSym}}{dt}(0^+) = ${fmtNum(dy0)}`, `A_1 + A_2 = ${fmtNum(D)},\\quad s_1A_1 + s_2A_2 = ${fmtNum(dy0)}`, `${exprTex}\\ \\text{${q.unit}}`],
        kind: 'answer',
      });
      dyn = [{ label: '\\alpha', value: alpha, unit: '1/s' }, { label: '\\omega_0', value: Math.sqrt(w0sq), unit: 'rad/s' }, { label: '\\text{type}', value: 0, unit: '', text: 'overdamped' }];
    } else if (Math.abs(disc) <= 1e-9 * w0sq) {
      const s = -alpha;
      const A1 = D, A2 = dy0 - s * A1;
      tEnd = 8 / alpha;
      exprTex = `${qSym}(t) = ${fmtNum(yi)} + (${fmtNum(A1)} ${A2 < 0 ? '-' : '+'} ${fmtNum(Math.abs(A2))}t)e^{-${fmtNum(alpha)}t}`;
      exprPlain = `${pn(yi)} + (${pn(A1)} ${A2 < 0 ? '−' : '+'} ${pn(Math.abs(A2))}t)·e^(−${pn(alpha)}t) ${q.unit}`;
      steps.push({ title: 'Step 5: Critically damped ($\\alpha = \\omega_0$)', text: 'A repeated root: the fastest response without overshoot.', math: [`s = -\\alpha = ${fmtNum(s)}`, `${qSym}(0^+) = ${fmtNum(y0p)},\\quad \\frac{d${qSym}}{dt}(0^+) = ${fmtNum(dy0)}`, `${exprTex}\\ \\text{${q.unit}}`], kind: 'answer' });
      dyn = [{ label: '\\alpha = \\omega_0', value: alpha, unit: 'rad/s' }, { label: '\\text{type}', value: 0, unit: '', text: 'critically damped' }];
    } else {
      const wd = Math.sqrt(-disc);
      const B1 = D, B2 = (dy0 + alpha * B1) / wd;
      tEnd = Math.min(6 / alpha, 12 * (2 * Math.PI) / wd);
      exprTex = `${qSym}(t) = ${fmtNum(yi)} + e^{-${fmtNum(alpha)}t}\\left(${fmtNum(B1)}\\cos ${fmtNum(wd)}t ${B2 < 0 ? '-' : '+'} ${fmtNum(Math.abs(B2))}\\sin ${fmtNum(wd)}t\\right)`;
      exprPlain = `${pn(yi)} + e^(−${pn(alpha)}t)·(${pn(B1)} cos ${pn(wd)}t ${B2 < 0 ? '−' : '+'} ${pn(Math.abs(B2))} sin ${pn(wd)}t) ${q.unit}`;
      steps.push({
        title: 'Step 5: Underdamped ($\\alpha < \\omega_0$)',
        text: 'Complex roots: the response rings (oscillates) at the damped frequency $\\omega_d$ while it decays.',
        math: [`\\omega_d = \\sqrt{\\omega_0^2 - \\alpha^2} = ${fmtNum(wd)}\\,\\text{rad/s}`, `${qSym}(0^+) = ${fmtNum(y0p)},\\quad \\frac{d${qSym}}{dt}(0^+) = ${fmtNum(dy0)}`, `B_1 = ${fmtNum(B1)},\\quad B_2 = \\frac{y'(0^+) + \\alpha B_1}{\\omega_d} = ${fmtNum(B2)}`, `${exprTex}\\ \\text{${q.unit}}`],
        kind: 'answer',
      });
      dyn = [{ label: '\\alpha', value: alpha, unit: '1/s' }, { label: '\\omega_d', value: wd, unit: 'rad/s' }, { label: '\\text{type}', value: 0, unit: '', text: 'underdamped' }];
    }
  } else {
    // higher order: estimate the slowest time constant from ‖A⁻¹‖
    let norm = 1;
    try {
      const inv = A.map((_, k) => solveLinear(A, A.map((__, j) => (j === k ? 1 : 0))));
      norm = Math.max(...inv.map((col) => col.reduce((s, v) => s + Math.abs(v), 0)));
    } catch {
      norm = 1;
    }
    tEnd = 6 * norm;
    steps.push({ title: `Step 4: ${n}th-order circuit`, text: `With ${n} storage elements the hand solution needs an order-${n} characteristic equation. The response below comes from the exact state equations.`, kind: 'info' });
  }

  // 5) simulate for the plot (RK4 on the state equations)
  const rho = Math.max(1e-30, ...A.map((r) => r.reduce((s, v) => s + Math.abs(v), 0)));
  if (!isFinite(tEnd) || tEnd <= 0) tEnd = 1;
  const nOut = 400;
  const dtMax = 0.4 / rho;
  const sub = Math.max(1, Math.ceil(tEnd / nOut / dtMax));
  const dt = tEnd / nOut / sub;
  const f = (x: number[]) => A.map((r, i) => r.reduce((s, a, j) => s + a * x[j], bvec[i]));
  let x = [...x0];
  const ts: number[] = [-0.08 * tEnd, 0], ys: number[] = [yMinus, yMinus];
  const yOf = (xx: number[]) => y0p + cvec.reduce((s, c, k) => s + c * (xx[k] - x0[k]), 0);
  ts.push(0);
  ys.push(yOf(x));
  for (let k = 1; k <= nOut; k++) {
    for (let j = 0; j < sub; j++) {
      const k1 = f(x);
      const k2 = f(x.map((v, i) => v + (dt / 2) * k1[i]));
      const k3 = f(x.map((v, i) => v + (dt / 2) * k2[i]));
      const k4 = f(x.map((v, i) => v + dt * k3[i]));
      x = x.map((v, i) => v + (dt / 6) * (k1[i] + 2 * k2[i] + 2 * k3[i] + k4[i]));
    }
    ts.push(k * (tEnd / nOut));
    ys.push(yOf(x));
  }
  const marks: { x: number; y: number; label: string }[] = [{ x: 0, y: y0p, label: `0⁺: ${fmtEng(y0p, q.unit)}` }];
  if (isFinite(yInf)) marks.push({ x: tEnd, y: yInf, label: `∞: ${fmtEng(yInf, q.unit)}` });
  if (n === 1 && A[0][0] < 0) {
    const tau = -1 / A[0][0];
    marks.push({ x: tau, y: yOf(x0.map((v, i) => v + (xInf ? (xInf[i] - v) * (1 - Math.exp(-1)) : 0))), label: `τ = ${fmtEng(tau, 's')}` });
  }
  const fig: Figure = { type: 'plot', title: `${qPlain}(t)`, xLabel: 't', yLabel: qPlain, xUnit: 's', yUnit: q.unit, series: [{ name: qPlain, xs: ts, ys }], marks };
  steps.push({ title: `Response of $${qSym}(t)$`, text: 'Exact response from the state equations (the short flat part on the left is t < 0).', figure: fig, highlight: [q.id], kind: 'info' });

  answers.push({ label: `${qSym}(0^-)`, value: yMinus, unit: q.unit }, { label: `${qSym}(0^+)`, value: y0p, unit: q.unit });
  if (isFinite(yInf)) answers.push({ label: `${qSym}(\\infty)`, value: yInf, unit: q.unit });
  answers.push(...dyn);
  if (exprPlain) answers.push({ label: `${qSym}(t)`, value: 0, unit: q.unit, text: exprPlain, note: 't ≥ 0' });
  if (target.kind === 'all')
    xs.forEach((s, k) => {
      if (s.b.id !== q.id) answers.push({ label: `${s.tex}(0^+)`, value: x0[k], unit: s.kind === 'vC' ? 'V' : 'A' }, ...(xInf ? [{ label: `${s.tex}(\\infty)`, value: xInf[k], unit: s.kind === 'vC' ? 'V' : 'A' }] : []));
    });

  return {
    solution: {
      method: 'auto',
      methodName: n === 1 ? 'First-order transient (classical method)' : n === 2 ? 'Second-order transient (RLC)' : 'Transient (state equations)',
      why: n === 1 ? `One storage element (${xs[0].b.id.startsWith('__') ? `${(red.merged.get(xs[0].b.id) ?? []).map((id) => net.branches.find((b) => b.id === id)?.label).join(', ')} combined into ${xs[0].b.label}` : xs[0].b.label}), so this is a **first-order** circuit: the response is fully described by an initial value, a final value and one time constant.` : n === 2 ? 'Two storage elements make a **second-order** circuit: the roots of the characteristic equation decide if it is overdamped, critically damped or underdamped.' : `A circuit with ${n} storage elements.`,
      steps,
      answers,
      table: [],
      nodeVoltages: [],
      warnings: [...notes, ...warnings],
      domainLabel: 'Transient · switching at t = 0',
    },
  };
  void nm;
}

export { isStorage };
