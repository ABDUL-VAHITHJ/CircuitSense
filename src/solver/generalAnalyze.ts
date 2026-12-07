/**
 * Analysis of circuits that the classic resistor-only engines cannot handle:
 * DC with capacitors, inductors, dependent sources, op-amps, diodes, switches…,
 * and AC steady state (phasors) for any circuit.
 */
import type { NetBranch, Netlist, Network } from '../model/netlist';
import { capNetworkSteps } from './storage';
import { acExtras } from './acExtras';
import { reduceSP } from './seriesParallel';
import type { AnalysisSettings, Method, Target } from '../model/types';
import { METHOD_INFO, omegaOf } from '../model/types';
import { fmtEng, fmtNum, texEng } from '../model/units';
import {
  abs, add, argDeg, conj, cx, div, fmtPolar, fmtRect, mul, neg, polar, scale, sub, texFactor, texPhasor, texPolar, texRect, tidy, ZERO, type Cx,
} from './complex';
import { texLabel } from './expr';
import { GenError, generalNodalSteps, hasDependent, solveGeneral, type GenOpts, type GenResult } from './general';
import type { Answer, Figure, Solution, Step, TableRow } from './types';

export type Want = 'current' | 'voltage' | 'power';

const UNIT: Record<string, string> = { R: 'Ω', C: 'F', L: 'H', V: 'V', I: 'A', D: 'V' };

/** "2.5 mA" in DC, "2.5 ∠ −30° mA" in AC. */
export function fmtQ(z: Cx, unit: string, ac: boolean): string {
  const t = tidy(z);
  if (!ac) return fmtEng(t.re, unit);
  const m = abs(t);
  if (m === 0) return `0 ${unit}`;
  return `${fmtEng(m, unit)} ∠ ${Number(argDeg(t).toFixed(2))}°`;
}
const texQ = (z: Cx, unit: string, ac: boolean) => (ac ? `${texPhasor(z)}\\,\\text{${unit}}` : texEng(tidy(z).re, unit));

/** Impedance of a two-terminal passive element (null if it is not one). */
export function impedanceOf(b: NetBranch, o: GenOpts): Cx | null {
  const w = o.mode === 'ac' ? o.omega ?? 0 : 0;
  if (b.type === 'R') return cx(b.value);
  if (o.mode !== 'ac') return null;
  if (b.type === 'C') return div(cx(1), cx(0, w * b.value));
  if (b.type === 'L') return cx(0, w * b.value);
  return null;
}

/** Time function a·cos(ωt + θ) for a phasor. */
export function timeTex(z: Cx, omega: number): string {
  const t = tidy(z);
  if (omega === 0) return fmtNum(t.re);
  const m = abs(t);
  if (m === 0) return '0';
  const ph = argDeg(t);
  return `${fmtNum(m)}\\cos(${fmtNum(omega)}t ${ph < 0 ? '-' : '+'} ${fmtNum(Math.abs(ph))}^\\circ)`;
}

/* ---------------------------------------------------------------- element results */

export function elementSteps(net: Network, r: GenResult, o: GenOpts, ids: string[], want: Want[]): { steps: Step[]; answers: Answer[] } {
  const steps: Step[] = [];
  const answers: Answer[] = [];
  const ac = o.mode === 'ac';
  const w = o.omega ?? 0;
  const nm = (n: string) => (n === net.ref ? '0' : net.names[n]);
  const VT = (n: string) => (n === net.ref ? '0' : `V_{${nm(n)}}`);
  const pf = ac ? (o.rms ? 1 : 0.5) : 1;
  for (const id of ids) {
    const b = net.branches.find((x) => x.id === id);
    if (!b) continue;
    const Lb = texLabel(b.label);
    const vab = r.vab[id], iab = r.i[id];
    const math: string[] = [];
    let text = '';
    const z = impedanceOf(b, o);
    const vLine = `V_{${b.label}} = ${VT(b.n1)} - ${VT(b.n2)} = ${texFactor(r.v[b.n1])} - ${texFactor(r.v[b.n2])} = ${texQ(vab, 'V', ac)}`;
    if (b.type === 'OA') {
      text = 'The op-amp output voltage comes straight from the solution; its output current is the extra unknown $I_o$.';
      math.push(`V_{out} = ${VT(b.n3!)} = ${texQ(r.v2[id], 'V', ac)}`, `I_{o} = ${texQ(r.i2[id], 'A', ac)}\\ \\text{(out of the output pin)}`);
      if (want.includes('voltage')) answers.push({ label: `V_{out,${b.label}}`, value: ac ? abs(r.v2[id]) : r.v2[id].re, unit: 'V', text: ac ? fmtQ(r.v2[id], 'V', true) : undefined, note: 'output to ground' });
      if (want.includes('current')) answers.push({ label: `I_{o,${b.label}}`, value: ac ? abs(r.i2[id]) : Math.abs(r.i2[id].re), unit: 'A', text: ac ? fmtQ(r.i2[id], 'A', true) : undefined, note: ac ? 'out of the output pin' : r.i2[id].re >= 0 ? 'flows out of the output pin' : 'flows into the output pin' });
      steps.push({ title: `Output of ${b.label}`, text, math, highlight: [id] });
      continue;
    }
    if (b.type === 'XF') {
      math.push(`V_1 = ${texQ(vab, 'V', ac)},\\quad I_1 = ${texQ(iab, 'A', ac)}`, `V_2 = ${texQ(r.v2[id], 'V', ac)},\\quad I_2 = ${texQ(r.i2[id], 'A', ac)}`);
      if (want.includes('voltage')) answers.push({ label: `V_{1,${b.label}}`, value: abs(vab), unit: 'V', text: fmtQ(vab, 'V', ac) }, { label: `V_{2,${b.label}}`, value: abs(r.v2[id]), unit: 'V', text: fmtQ(r.v2[id], 'V', ac) });
      if (want.includes('current')) answers.push({ label: `I_{1,${b.label}}`, value: abs(iab), unit: 'A', text: fmtQ(iab, 'A', ac), note: 'into the primary dot' }, { label: `I_{2,${b.label}}`, value: abs(r.i2[id]), unit: 'A', text: fmtQ(r.i2[id], 'A', ac), note: 'into the secondary dot' });
      steps.push({ title: `Transformer ${b.label}`, text: 'Both winding currents are unknowns of the system, so they come straight from the solution (currents into the dotted terminals).', math, highlight: [id] });
      continue;
    }
    math.push(vLine);
    if (z) {
      text = ac ? 'Ohm\'s law with impedances: $I = V / Z$ (divide the magnitudes, subtract the angles).' : "Ohm's law: $I = V / R$.";
      math.push(`I_{${b.label}} = \\frac{V_{${b.label}}}{Z_{${b.label}}} = \\frac{${texFactor(vab)}}{${texRect(z)}} = ${texQ(iab, 'A', ac)}`);
    } else if (b.type === 'V' || b.type === 'SC' || b.type === 'SW' || b.type === 'D' || b.type === 'E' || b.type === 'H' || (b.type === 'L' && !ac) || (b.type === 'C' && o.mode === 'state')) {
      text = `The current through ${b.label} was one of the unknowns, so read it from the solution (positive = from node ${nm(b.n1)} through ${b.label} to node ${nm(b.n2)}).`;
      math.push(`I_{${b.label}} = ${texQ(iab, 'A', ac)}`);
    } else if (b.type === 'I') {
      text = `A current source fixes its current; the voltage across it comes from the node voltages.`;
      math.push(`I_{${b.label}} = ${texQ(neg(iab), 'A', ac)}\\ \\text{(toward the arrow)}`);
    } else if (b.type === 'G' || b.type === 'F') {
      text = `A dependent current source: its current is the gain times the controlling variable.`;
      math.push(`I_{${b.label}} = ${fmtNum(b.value)} \\times ${texFactor(div(neg(iab), cx(b.value || 1)))} = ${texQ(neg(iab), 'A', ac)}\\ \\text{(toward the arrow)}`);
    } else if (b.type === 'C' && !ac) {
      text = 'In DC steady state no current flows through a capacitor.';
      math.push(`I_{${b.label}} = 0`);
    } else math.push(`I_{${b.label}} = ${texQ(iab, 'A', ac)}`);
    const pAbs = r.p[id];
    if (want.includes('power')) {
      if (ac) {
        math.push(`S_{${b.label}} = ${o.rms ? '' : '\\tfrac{1}{2}'}V I^{*} = ${texRect(pAbs)}\\,\\text{VA}`);
        const P = tidy(pAbs).re, Q = tidy(pAbs).im;
        const S = abs(pAbs);
        math.push(`P = ${texEng(P, 'W')},\\quad Q = ${texEng(Q, 'VAR')},\\quad |S| = ${texEng(S, 'VA')}${S > 0 ? `,\\quad \\text{pf} = \\cos\\theta = ${fmtNum(Math.abs(P) / S)}\\ (${Q > 1e-12 ? 'lagging' : Q < -1e-12 ? 'leading' : 'unity'})` : ''}`);
      } else {
        const P = pAbs.re;
        if (b.type === 'R') math.push(`P = I^2 R = (${fmtNum(iab.re)})^2 \\times ${fmtNum(b.value)} = ${texEng(P, 'W')}\\ \\text{(absorbed)}`);
        else math.push(`P = V \\times I = ${fmtNum(vab.re)} \\times ${fmtNum(iab.re)} = ${texEng(P, 'W')}\\ \\text{(${P >= 0 ? 'absorbed' : 'delivered'}, passive sign convention)}`);
      }
    }
    const itxt = (x: Cx) => (abs(x) < 1e-12 ? 'no current flows' : `from node ${nm(x.re >= 0 ? b.n1 : b.n2)} to node ${nm(x.re >= 0 ? b.n2 : b.n1)}`);
    if (want.includes('current')) {
      if (ac) answers.push({ label: `I_{${b.label}}`, value: abs(iab), unit: 'A', text: fmtQ(iab, 'A', true), note: `reference direction node ${nm(b.n1)} → ${nm(b.n2)}; i(t) = ${timeTex(iab, w).replace(/\\cos/, 'cos').replace(/\^\\circ/g, '°').replace(/\\/g, '')}` });
      else answers.push({ label: `I_{${b.label}}`, value: Math.abs(iab.re), unit: 'A', note: b.type === 'I' ? 'fixed by the source' : itxt(iab) });
    }
    if (want.includes('voltage')) {
      if (ac) answers.push({ label: `V_{${b.label}}`, value: abs(vab), unit: 'V', text: fmtQ(vab, 'V', true), note: `node ${nm(b.n1)} relative to node ${nm(b.n2)}` });
      else answers.push({ label: `V_{${b.label}}`, value: Math.abs(vab.re), unit: 'V', note: Math.abs(vab.re) < 1e-12 ? undefined : `node ${nm(vab.re > 0 ? b.n1 : b.n2)} is the + side` });
    }
    if (want.includes('power')) {
      if (ac) {
        const P = tidy(pAbs).re, Q = tidy(pAbs).im;
        answers.push({ label: `P_{${b.label}}`, value: P, unit: 'W', note: `average power absorbed${pf === 0.5 ? ' (peak phasors: ½·Re{V I*})' : ''}` });
        answers.push({ label: `Q_{${b.label}}`, value: Q, unit: 'VAR', note: 'reactive power absorbed' });
        answers.push({ label: `S_{${b.label}}`, value: abs(pAbs), unit: 'VA', text: `${fmtRect(pAbs)} VA`, note: 'complex power' });
      } else answers.push({ label: `P_{${b.label}}`, value: Math.abs(pAbs.re), unit: 'W', note: pAbs.re >= 0 ? 'absorbed' : 'delivered' });
    }
    if (!ac && o.mode === 'dc' && b.type === 'C' && want.includes('voltage')) {
      const v = Math.abs(vab.re);
      math.push(`Q_{${b.label}} = C\\,V = ${texEng(b.value, 'F')} \\times ${fmtNum(v)}\\,\\text{V} = ${texEng(b.value * v, 'C')}`, `W_{${b.label}} = \\tfrac12 C V^2 = ${texEng(0.5 * b.value * v * v, 'J')}\\ \\text{(energy stored)}`);
      answers.push({ label: `Q_{${b.label}}`, value: b.value * v, unit: 'C', note: 'charge on each plate' }, { label: `W_{${b.label}}`, value: 0.5 * b.value * v * v, unit: 'J', note: 'energy stored' });
    }
    if (!ac && o.mode === 'dc' && b.type === 'L' && want.includes('current')) {
      const i = Math.abs(iab.re);
      math.push(`W_{${b.label}} = \\tfrac12 L I^2 = \\tfrac12 \\times ${fmtNum(b.value)} \\times ${fmtNum(i)}^2 = ${texEng(0.5 * b.value * i * i, 'J')}\\ \\text{(energy stored)}`);
      answers.push({ label: `W_{${b.label}}`, value: 0.5 * b.value * i * i, unit: 'J', note: 'energy stored in the magnetic field' });
    }
    steps.push({ title: `Find ${want.join(' & ')} for ${b.label}`, text, math, highlight: [id] });
    void Lb;
  }
  return { steps, answers };
}

/* ---------------------------------------------------------------- Thevenin / Norton / max power */

export interface GTheveninOut {
  steps: Step[];
  answers: Answer[];
  vth: Cx;
  zth: Cx;
  error?: string;
}

const prune = (net: Network): Network => {
  const seen = new Set([net.ref]);
  let grow = true;
  while (grow) {
    grow = false;
    for (const b of net.branches) {
      const ns = [b.n1, b.n2, b.n3, b.n4].filter(Boolean) as string[];
      if (ns.some((n) => seen.has(n)) && !ns.every((n) => seen.has(n))) {
        ns.forEach((n) => seen.add(n));
        grow = true;
      }
    }
  }
  return { ...net, nodes: net.nodes.filter((n) => seen.has(n)), branches: net.branches.filter((b) => seen.has(b.n1)) };
};

export function generalThevenin(net: Network, P: string, Q: string, loadId: string | undefined, kind: 'thevenin' | 'norton' | 'maxpower', o: GenOpts): GTheveninOut {
  const steps: Step[] = [];
  const answers: Answer[] = [];
  const ac = o.mode === 'ac';
  const Z = ac ? 'Z' : 'R';
  const nm = (n: string) => (n === net.ref ? '0' : net.names[n]);
  const fail = (error: string): GTheveninOut => ({ steps, answers, vth: ZERO, zth: ZERO, error });
  if (P === Q) return fail('The two terminals are the same node. Pick two different nodes.');
  if (net.branches.some((b) => b.type === 'D')) return fail("Thevenin's theorem needs a linear circuit, and diodes are not linear. Use nodal analysis instead.");
  const load = loadId ? net.branches.find((b) => b.id === loadId) : undefined;
  const zl = load ? impedanceOf(load, o) : null;
  if (load && !zl) return fail(`The load ${load.label} must be a resistor${ac ? ', capacitor or inductor' : ''}.`);
  const controls = (how: 'v' | 'i') => net.branches.some((b) => b.el?.ctrl === load?.id && (how === 'v' ? b.type === 'E' || b.type === 'G' : b.type === 'H' || b.type === 'F'));
  if (load && controls('i')) return fail(`The current in ${load.label} controls a dependent source, so ${load.label} cannot simply be removed. Use nodal analysis for this one.`);
  // a load whose voltage controls a dependent source stays as an open-circuit marker, so v_load = v_ab
  const net2 = prune(load ? { ...net, branches: net.branches.map((b) => (b.id === load.id ? (controls('v') ? { ...b, type: 'OC' as const } : null) : b)).filter((b): b is NetBranch => !!b) } : net);
  if (!net2.nodes.includes(P) || !net2.nodes.includes(Q)) return fail(`After removing ${load?.label ?? 'the load'}, a terminal is no longer connected to the rest of the circuit.`);
  const dep = hasDependent(net2);
  steps.push({
    title: load ? `Remove the load ${load.label}` : 'Mark the terminals',
    text:
      (load ? `Take ${load.label} out and call its ends **a** (node ${nm(P)}) and **b** (node ${nm(Q)}). ` : `Terminals: **a** = node ${nm(P)}, **b** = node ${nm(Q)}. `) +
      `Everything seen from a-b behaves like one source and one ${ac ? 'impedance' : 'resistance'}.` +
      (dep ? ' The circuit has **dependent sources**: they stay ON in every step, so we find the equivalent with a test source (or $V_{oc}/I_{sc}$).' : ''),
    highlight: load ? [load.id] : undefined,
    tip: 'Recipe: (1) open-circuit voltage → V_th, (2) independent sources off and look back in → ' + (ac ? 'Z_th' : 'R_th') + ', (3) put the load back.',
  });

  // V_th
  let vth: Cx;
  try {
    const out = generalNodalSteps(net2, o, { intro: 'With a-b open, no current flows into the terminals.' });
    vth = sub(out.res.v[P], out.res.v[Q]);
    steps.push({
      title: `Step 1: Open-circuit voltage $V_{th}$`,
      text: 'Solve the circuit with a-b open (details inside), then take the voltage between a and b.',
      sub: out.steps,
      math: [`V_{th} = V_{${nm(P)}}${Q === net.ref ? '' : ` - V_{${nm(Q)}}`} = ${texQ(vth, 'V', ac)}`],
    });
  } catch (e) {
    if (e instanceof GenError) return fail(`After removing ${load?.label ?? 'the load'} the remaining circuit has no unique solution (for example a current source left in series with the open terminals).`);
    throw e;
  }

  // Z_th with a test source
  const off: GenOpts = { ...o, source: (b) => (b.type === 'V' || b.type === 'I' ? (b.id.startsWith('__') ? undefined : ZERO) : undefined) };
  const test: NetBranch = { id: '__test', label: 'Itest', type: 'I', value: 1, n1: P, n2: Q };
  let zth: Cx;
  try {
    const out = generalNodalSteps(net2, { ...off, extra: [test] }, { intro: 'Every independent source is turned off (voltage source → short, current source → open). A **1 A test current** is pushed into terminal a.' });
    zth = sub(out.res.v[P], out.res.v[Q]);
    steps.push({
      title: `Step 2: Thevenin ${ac ? 'impedance' : 'resistance'} $${Z}_{th}$`,
      text: `Turn off the independent sources${dep ? ' (dependent sources stay on)' : ''}, connect a 1 A test source to a-b and find the voltage it creates: $${Z}_{th} = V_{test}/1\\,\\text{A}$.`,
      sub: out.steps,
      math: [`${Z}_{th} = \\frac{V_{test}}{1\\,\\text{A}} = ${ac ? `${texPhasor(zth)}\\,\\Omega` : texEng(zth.re, 'Ω')}`],
      highlight: net2.branches.filter((b) => b.type === 'V' || b.type === 'I').map((b) => b.id),
    });
  } catch (e) {
    if (!(e instanceof GenError)) throw e;
    return fail(`Looking back into a-b with the sources off there is no closed path, so the Thevenin ${ac ? 'impedance' : 'resistance'} is infinite (for example a capacitor in DC, or an open switch).`);
  }
  // cross-check with the short-circuit current
  try {
    const sc: NetBranch = { id: '__sc', label: 'SC_{ab}', type: 'SC', value: 0, n1: P, n2: Q };
    const r = solveGeneral(net2, { ...o, extra: [sc] });
    const isc = r.i['__sc'];
    if (abs(isc) > 1e-12 && abs(vth) > 1e-12)
      steps.push({
        title: 'Check with the short-circuit current',
        kind: 'check',
        text: 'Short a-b and find the current from a to b. The ratio $V_{oc}/I_{sc}$ must give the same value.',
        math: [`I_{sc} = ${texQ(isc, 'A', ac)},\\qquad \\frac{V_{th}}{I_{sc}} = ${ac ? texPhasor(div(vth, isc)) : texEng(div(vth, isc).re, 'Ω')} \\;${abs(sub(div(vth, isc), zth)) < 1e-6 * Math.max(1, abs(zth)) ? '\\checkmark' : ''}`],
      });
  } catch {
    /* no check */
  }

  const zText = (z: Cx) => (ac ? `${fmtRect(z)} Ω` : fmtEng(z.re, 'Ω'));
  if (kind === 'norton') {
    const iN = div(vth, zth);
    steps.push({
      title: 'Norton equivalent circuit',
      text: `Norton current = short-circuit current between a and b = $V_{th}/${Z}_{th}$. $${Z}_N = ${Z}_{th}$.`,
      math: [`I_N = \\frac{V_{th}}{${Z}_{th}} = \\frac{${texFactor(vth)}}{${texFactor(zth)}} = ${texQ(iN, 'A', ac)}`, `${Z}_N = ${Z}_{th} = ${ac ? texRect(zth) + '\\,\\Omega' : texEng(zth.re, 'Ω')}`],
      figure: { type: 'norton', in: abs(iN), rn: zth.re, rl: load?.value, loadLabel: load?.label, inText: fmtQ(iN, 'A', ac), rnText: zText(zth), rlText: zl ? zText(zl) : undefined, z: ac },
    });
    answers.push({ label: 'I_N', value: ac ? abs(iN) : iN.re, unit: 'A', text: ac ? fmtQ(iN, 'A', true) : undefined, note: 'arrow points toward terminal a' });
    answers.push({ label: `${Z}_N`, value: ac ? abs(zth) : zth.re, unit: 'Ω', text: ac ? zText(zth) : undefined });
  } else {
    steps.push({
      title: 'Thevenin equivalent circuit',
      text: `Everything seen from a-b is now $V_{th}$ in series with $${Z}_{th}$.`,
      math: [`V_{th} = ${texQ(vth, 'V', ac)},\\qquad ${Z}_{th} = ${ac ? texRect(zth) + '\\,\\Omega' : texEng(zth.re, 'Ω')}`],
      figure: { type: 'thevenin', vth: ac ? abs(vth) : vth.re, rth: zth.re, rl: load?.value, loadLabel: load?.label, vthText: fmtQ(vth, 'V', ac), rthText: zText(zth), rlText: zl ? zText(zl) : undefined, z: ac },
    });
    answers.push({ label: 'V_{th}', value: ac ? abs(vth) : vth.re, unit: 'V', text: ac ? fmtQ(vth, 'V', true) : undefined, note: `terminal a (node ${nm(P)}) is the + reference` });
    answers.push({ label: `${Z}_{th}`, value: ac ? abs(zth) : zth.re, unit: 'Ω', text: ac ? zText(zth) : undefined });
  }

  if (load && zl && kind !== 'maxpower') {
    const iL = div(vth, add(zth, zl));
    const pf = ac ? (o.rms ? 1 : 0.5) : 1;
    const P_ = abs(iL) ** 2 * zl.re * pf;
    steps.push({
      title: `Step 3: Put ${load.label} back`,
      text: 'The load now sits in a single loop with the equivalent source, so Ohm\'s law gives its current.',
      math: [
        `I_{${load.label}} = \\frac{V_{th}}{${Z}_{th} + ${Z}_{${load.label}}} = \\frac{${texFactor(vth)}}{${texFactor(zth)} + ${texFactor(zl)}} = ${texQ(iL, 'A', ac)}`,
        `V_{${load.label}} = I_{${load.label}} \\times ${Z}_{${load.label}} = ${texQ(mul(iL, zl), 'V', ac)}${load.type === 'R' ? `,\\qquad P_{${load.label}} = ${pf === 0.5 ? '\\tfrac12' : ''}|I|^2 R = ${texEng(P_, 'W')}` : ''}`,
      ],
      highlight: [load.id],
      tip: load.type === 'R' && zth.re > 0 ? `Maximum power transfer: choose "Maximum power transfer" in What to find to see the best load and the power it gets.` : undefined,
    });
    answers.push({ label: `I_{${load.label}}`, value: ac ? abs(iL) : Math.abs(iL.re), unit: 'A', text: ac ? fmtQ(iL, 'A', true) : undefined, note: ac ? `from node ${nm(P)} to node ${nm(Q)} through ${load.label}` : Math.abs(iL.re) < 1e-12 ? undefined : `flows from node ${nm(iL.re > 0 ? P : Q)} to node ${nm(iL.re > 0 ? Q : P)} through ${load.label}` });
  }

  if (kind === 'maxpower') steps.push(...maxPowerSteps(vth, zth, load, o, answers));
  return { steps, answers, vth, zth };
}

/** The maximum-power-transfer conclusion, given the Thevenin equivalent. */
export function maxPowerSteps(vth: Cx, zth: Cx, load: NetBranch | undefined, o: GenOpts, answers: Answer[]): Step[] {
  const steps: Step[] = [];
  const ac = o.mode === 'ac';
  const pf = ac ? (o.rms ? 1 : 0.5) : 1;
  const R = zth.re, X = zth.im;
  const V = abs(vth);
  if (!(R > 1e-12)) {
    steps.push({ title: 'Maximum power transfer', text: `$R_{th} = 0$, so the power keeps growing as the load resistance falls: there is no finite maximum.`, kind: 'info' });
    return steps;
  }
  const curve = (RL: number) => (pf * V * V * RL) / ((R + RL) ** 2 + X * X);
  if (!ac) {
    const pmax = (V * V) / (4 * R);
    steps.push({
      title: 'Maximum power transfer',
      text: 'A load gets the most power when its resistance **equals the Thevenin resistance**. Then half of the source power is lost in $R_{th}$ (50 % efficiency).',
      math: [`R_L = R_{th} = ${texEng(R, 'Ω')}`, `P_{max} = \\frac{V_{th}^2}{4R_{th}} = \\frac{(${fmtNum(vth.re)})^2}{4 \\times ${fmtNum(R)}} = ${texEng(pmax, 'W')}`],
      figure: powerPlot(curve, R, pmax, 'R_L'),
      highlight: load ? [load.id] : undefined,
    });
    answers.push({ label: 'R_{L,\\,opt}', value: R, unit: 'Ω' }, { label: 'P_{max}', value: pmax, unit: 'W' });
    if (load && load.type === 'R') {
      const now = curve(load.value);
      answers.push({ label: `P_{${load.label}}`, value: now, unit: 'W', note: `with the present ${fmtEng(load.value, 'Ω')} (${fmtNum((100 * now) / pmax)} % of the maximum)` });
    }
    return steps;
  }
  const pmax = (pf * V * V) / (4 * R);
  const zl = conj(zth);
  const rOnly = Math.hypot(R, X);
  const pR = curve(rOnly);
  steps.push({
    title: 'Maximum power transfer (AC)',
    text:
      'With a load that can have any impedance, the best choice is the **complex conjugate** of $Z_{th}$: the reactances cancel and the resistances match.' +
      `\nIf the load must be a pure resistor, the best value is $R_L = |Z_{th}|$ instead.` +
      (o.rms ? '' : '\nPhasors here are peak values, so average power has a factor ½.'),
    math: [
      `Z_L = Z_{th}^{*} = ${texRect(zl)}\\,\\Omega`,
      `P_{max} = \\frac{${o.rms ? '' : '\\tfrac12'}|V_{th}|^2}{4R_{th}}${o.rms ? '' : ''} = \\frac{${o.rms ? '' : '0.5 \\times '}${fmtNum(V)}^2}{4 \\times ${fmtNum(R)}} = ${texEng(pmax, 'W')}`,
      `\\text{Resistive load only: } R_L = |Z_{th}| = ${texEng(rOnly, 'Ω')},\\quad P = ${texEng(pR, 'W')}`,
    ],
    figure: powerPlot(curve, rOnly, pR, 'R_L (resistive load)'),
    highlight: load ? [load.id] : undefined,
  });
  answers.push(
    { label: 'Z_{L,\\,opt}', value: abs(zl), unit: 'Ω', text: `${fmtRect(zl)} Ω`, note: 'conjugate match' },
    { label: 'P_{max}', value: pmax, unit: 'W', note: 'average power' },
    { label: 'R_{L}\\ (\\text{resistive})', value: rOnly, unit: 'Ω', note: `gets ${fmtEng(pR, 'W')}` },
  );
  return steps;
}

function powerPlot(curve: (r: number) => number, ropt: number, pmax: number, xLabel: string): Figure {
  const xs: number[] = [], ys: number[] = [];
  const top = ropt * 5;
  for (let k = 0; k <= 160; k++) {
    const r = (top * k) / 160;
    xs.push(r);
    ys.push(curve(r));
  }
  return { type: 'plot', title: 'Load power vs load resistance', xLabel, yLabel: 'P', xUnit: 'Ω', yUnit: 'W', series: [{ name: 'P(R_L)', xs, ys }], marks: [{ x: ropt, y: pmax, label: `max ${fmtEng(pmax, 'W')} at ${fmtEng(ropt, 'Ω')}` }] };
}

/* ---------------------------------------------------------------- superposition */

interface SupTarget {
  kind: 'current' | 'voltage' | 'power' | 'nodeVoltage';
  el?: string;
  node?: string;
}

export function generalSuperposition(net: Network, t: SupTarget, o: GenOpts, settings: AnalysisSettings): { steps: Step[]; answers: Answer[]; error?: string } {
  const steps: Step[] = [];
  const answers: Answer[] = [];
  const sources = net.branches.filter((b) => b.type === 'V' || b.type === 'I');
  if (sources.length < 1) return { steps, answers, error: 'There are no independent sources to superpose.' };
  if (net.branches.some((b) => b.type === 'D')) return { steps, answers, error: 'Superposition only holds for linear circuits, and diodes are not linear.' };
  const nm = (n: string) => (n === net.ref ? '0' : net.names[n]);
  const el = t.el ? net.branches.find((b) => b.id === t.el) : undefined;
  const qty = t.kind === 'current' || t.kind === 'power' ? 'I' : 'V';
  const unit = qty === 'I' ? 'A' : 'V';
  const sym = t.kind === 'nodeVoltage' ? `V_{${nm(t.node!)}}` : `${qty}_{${el!.label}}`;
  const ac = o.mode === 'ac';
  const baseW = omegaOf(settings);
  const wOf = (s: NetBranch) => (ac ? (s.el?.freq !== undefined ? 2 * Math.PI * s.el.freq : baseW) : 0);
  const mixed = ac && new Set(sources.map((s) => Math.round(wOf(s) * 1e6))).size > 1;
  steps.push({
    title: 'Idea of superposition',
    text:
      `In a linear circuit each **independent** source acts on its own. Turn on one source at a time (others off: voltage source → short, current source → open), find ${qty === 'I' ? 'the current' : 'the voltage'}, then add the results.` +
      (hasDependent(net) ? ' **Dependent sources are never turned off**: they stay in every sub-circuit.' : '') +
      (mixed ? '\nThe sources have **different frequencies**, so each one is solved with its own ω and the answers are added **in the time domain** (phasors at different frequencies cannot be added).' : ''),
    tip: t.kind === 'power' ? 'Power is not found by adding powers from each source when they share a frequency: add the currents first. (For different frequencies, the average powers do add.)' : undefined,
    highlight: sources.map((s) => s.id),
  });
  const parts: { s: NetBranch; val: Cx; w: number }[] = [];
  for (const s of sources) {
    const w = wOf(s);
    const sub: GenOpts = { ...o, mode: ac && w === 0 ? 'dc' : o.mode, omega: w, source: (b) => (b.type === 'V' || b.type === 'I') && !b.id.startsWith('__') ? (b.id === s.id ? (ac ? polar(b.value, b.el?.phase ?? 0) : cx(b.value)) : ZERO) : undefined };
    let out;
    try {
      out = generalNodalSteps(net, sub, { intro: `Only ${s.label} is on${ac ? (w === 0 ? ' (it is a DC source, so use DC rules: C open, L short)' : ` (ω = ${fmtNum(w)} rad/s)`) : ''}.` });
    } catch (e) {
      if (e instanceof GenError) return { steps, answers, error: `With only ${s.label} on: ${e.message}` };
      throw e;
    }
    const r = out.res;
    const val = t.kind === 'nodeVoltage' ? r.v[t.node!] ?? ZERO : qty === 'I' ? r.i[el!.id] : r.vab[el!.id];
    parts.push({ s, val, w });
    const k = parts.length;
    const acPart = ac && w !== 0;
    steps.push({
      title: `Only ${s.label} on`,
      text: `Turn off ${sources.filter((o2) => o2 !== s).map((o2) => `${o2.label} (${o2.type === 'V' ? 'short' : 'open'})`).join(', ') || 'nothing else'} and solve (details inside).` + (el ? ` Positive direction: ${qty === 'I' ? `from node ${nm(el.n1)} to node ${nm(el.n2)}` : `node ${nm(el.n1)} relative to node ${nm(el.n2)}`}.` : ''),
      sub: out.steps,
      math: [`${sym.replace('_{', `^{(${k})}_{`)} = ${acPart ? `${texPhasor(val)}\\,\\text{${unit}}` : texEng(tidy(val).re, unit)}${mixed ? `\\quad\\Rightarrow\\quad ${timeTex(val, w)}` : ''}`],
      highlight: [s.id, ...(el ? [el.id] : [])],
    });
  }
  const pf = o.rms ? 1 : 0.5;
  if (!mixed) {
    const total = parts.reduce((s, p) => add(s, p.val), ZERO);
    steps.push({
      title: 'Add the contributions',
      text: ac ? 'All sources share one frequency, so add the phasors (as complex numbers).' : 'Add every contribution, keeping its sign.',
      math: [`${sym} = ${parts.map((_, k) => sym.replace('_{', `^{(${k + 1})}_{`)).join(' + ')} = ${parts.map((p) => texFactor(p.val)).join(' + ')} = ${ac ? `${texPhasor(total)}\\,\\text{${unit}}` : texEng(tidy(total).re, unit)}`],
      highlight: el ? [el.id] : undefined,
    });
    if (t.kind === 'power' && el) {
      const P = el.type === 'R' ? abs(total) ** 2 * el.value * (ac ? pf : 1) : 0;
      steps.push({ title: `Power in ${el.label}`, text: 'Use the total current.', math: [`P = ${ac && pf === 0.5 ? '\\tfrac12' : ''}|I|^2 R = ${texEng(P, 'W')}`], highlight: [el.id] });
      answers.push({ label: `P_{${el.label}}`, value: P, unit: 'W', note: 'absorbed' });
    } else if (ac) answers.push({ label: sym, value: abs(total), unit, text: fmtQ(total, unit, true) });
    else answers.push({ label: sym, value: el ? Math.abs(total.re) : total.re, unit, note: el && Math.abs(total.re) > 1e-12 ? (qty === 'I' ? `flows from node ${nm(total.re > 0 ? el.n1 : el.n2)} to node ${nm(total.re > 0 ? el.n2 : el.n1)}` : `node ${nm(total.re > 0 ? el.n1 : el.n2)} is the + side`) : undefined });
  } else {
    const terms = parts.map((p) => timeTex(p.val, p.w)).filter((x) => x !== '0');
    const fn = `${qty === 'I' ? 'i' : 'v'}(t) = ${terms.join(' + ').replace(/\+ -/g, '- ') || '0'}`;
    steps.push({ title: 'Add in the time domain', text: 'Each contribution is a sinusoid (or a constant for a DC source); write each as a time function and add.', math: [`${fn}\\ \\text{${unit}}`], highlight: el ? [el.id] : undefined });
    answers.push({ label: qty === 'I' ? 'i(t)' : 'v(t)', value: 0, unit, text: fn.replace(/^.*?= /, '').replace(/\\cos/g, 'cos').replace(/\^\\circ/g, '°').replace(/\\/g, '') + ` ${unit}` });
    if (t.kind === 'power' && el && el.type === 'R') {
      const P = parts.reduce((s, p) => s + (p.w === 0 ? tidy(p.val).re ** 2 : pf * abs(p.val) ** 2) * el.value, 0);
      steps.push({
        title: `Average power in ${el.label}`,
        text: 'Sinusoids at different frequencies (and a DC term) do not interact on average, so **average powers add** here.',
        math: [`P = ${parts.map((p) => (p.w === 0 ? `(${fmtNum(tidy(p.val).re)})^2` : `${o.rms ? '' : '\\tfrac12'}(${fmtNum(abs(p.val))})^2`)).join(' + ')}\\ \\times ${fmtNum(el.value)} = ${texEng(P, 'W')}`],
        highlight: [el.id],
      });
      answers.push({ label: `P_{${el.label}}`, value: P, unit: 'W', note: 'average power absorbed' });
    }
  }
  return { steps, answers };
}

/* ---------------------------------------------------------------- the analysis entry point */

export interface GeneralIn {
  netlist: Netlist;
  target: Target;
  method: Method;
  settings: AnalysisSettings;
  nodeOf: (k?: string) => string | undefined;
}

export function analyzeGeneral({ netlist, target, method, settings, nodeOf }: GeneralIn): { solution?: Solution; error?: string } {
  const net = netlist.network;
  const ac = settings.domain === 'ac';
  const omega = omegaOf(settings);
  const o: GenOpts = { mode: ac ? 'ac' : 'dc', omega, rms: settings.rms };
  const nm = (n: string) => (n === net.ref ? '0' : net.names[n]);
  const branch = (id?: string) => net.branches.find((b) => b.id === id);
  const warnings = netlist.issues.filter((i) => i.level === 'warning').map((i) => i.text);
  const notes: string[] = [];
  if (ac && !(omega > 0)) return { error: 'Set a frequency greater than 0 for AC analysis.' };
  if (!ac && net.branches.some((b) => b.type === 'XF' && (b.el?.xmode ?? 'ideal') === 'ideal'))
    return { error: 'A transformer only works with changing (AC) signals. Switch the analysis to **AC** and set the frequency.' };

  const sources = net.branches.filter((b) => b.type === 'V' || b.type === 'I');
  const mixed = ac && new Set(sources.map((s) => Math.round((s.el?.freq !== undefined ? 2 * Math.PI * s.el.freq : omega) * 1e6))).size > 1;

  const capOnly = !ac && net.branches.filter((b) => b.type === 'V').length === 1 && net.branches.every((b) => b.type === 'V' || b.type === 'C') && net.branches.some((b) => b.type === 'C');
  let full: GenResult;
  try {
    full = solveGeneral(net, o);
  } catch (e) {
    if (e instanceof GenError) return { error: e.message };
    throw e;
  }

  // ---- choose method
  let m: Method = method;
  let why = '';
  const elTarget = target.kind === 'current' || target.kind === 'voltage' || target.kind === 'power' ? branch(target.el) : undefined;
  const reasonGeneral =
    net.branches.some((b) => b.type === 'E' || b.type === 'G' || b.type === 'H' || b.type === 'F')
      ? 'dependent sources'
      : net.branches.some((b) => b.type === 'OA')
        ? 'an op-amp'
        : net.branches.some((b) => b.type === 'D')
          ? 'diodes'
          : 'these elements';
  if (target.kind === 'thevenin' || target.kind === 'norton' || target.kind === 'maxpower') {
    m = target.kind === 'norton' ? 'norton' : 'thevenin';
    why = target.kind === 'maxpower' ? 'Maximum power transfer is found from the Thevenin equivalent seen by the load.' : `You asked for the ${target.kind === 'thevenin' ? 'Thevenin' : 'Norton'} equivalent.`;
  } else if (target.kind === 'req') {
    m = 'nodal';
    why = `The equivalent ${ac ? 'impedance' : 'resistance'} is found with all independent sources off and a 1 A test source between the two nodes.`;
  } else {
    if (m === 'mesh') {
      notes.push(`Mesh analysis here is only written out for resistor circuits; with ${ac ? 'phasors' : reasonGeneral} we use (modified) nodal analysis, which works for every circuit.`);
      m = 'nodal';
    }
    if (m === 'series-parallel' && !capOnly) {
      notes.push('Series-parallel reduction is written out for resistor circuits and for capacitor networks with one battery. Using nodal analysis.');
      m = 'nodal';
    }
    if (capOnly && (m === 'auto' || m === 'series-parallel') && target.kind !== 'nodeVoltage') {
      m = 'series-parallel';
      why = 'Only capacitors and one battery: the textbook way is to **combine the capacitors** into one $C_{eq}$, find the total charge $Q = C_{eq}V$, and share it back out (series → same charge, parallel → same voltage).';
    }
    if ((m === 'thevenin' || m === 'norton') && !(elTarget && impedanceOf(elTarget, o))) {
      notes.push(`${METHOD_INFO[m].short} needs a load (a resistor${ac ? ', capacitor or inductor' : ''}): choose current/voltage/power of one. Using nodal analysis.`);
      m = 'nodal';
    }
    if (m === 'superposition' && (target.kind === 'all' || sources.length < 2 || (elTarget && !['R', 'C', 'L'].includes(elTarget.type)))) {
      notes.push(target.kind === 'all' ? 'Superposition finds one quantity at a time; pick a current, voltage or node.' : sources.length < 2 ? 'There is only one independent source, so superposition is just the ordinary solution.' : 'Superposition is shown for R, L, C currents/voltages and node voltages.');
      m = 'nodal';
    }
    if (mixed && m !== 'superposition') {
      if (target.kind === 'all' || (elTarget && !['R', 'C', 'L'].includes(elTarget.type)))
        return { error: 'The sources have different frequencies, so the circuit must be solved by superposition one quantity at a time. Pick the current or voltage of a resistor, capacitor or inductor (or a node voltage).' };
      notes.push('The sources have different frequencies, so **superposition is required** (one phasor solution per frequency, added in the time domain).');
      m = 'superposition';
    }
    if (m === 'auto') m = 'nodal';
    if (!why)
      why =
        m === 'nodal'
          ? ac
            ? 'Nodal analysis with phasors works for any AC circuit: it is DC nodal analysis with impedances instead of resistances.'
            : `With ${reasonGeneral} in the circuit, modified nodal analysis is the general, reliable method.`
          : `You chose ${METHOD_INFO[m].name}.`;
  }

  let steps: Step[] = [];
  let answers: Answer[] = [];
  const want: Want[] = target.kind === 'current' ? ['current'] : target.kind === 'voltage' ? ['voltage'] : target.kind === 'power' ? ['power', 'current'] : ['current', 'voltage'];
  try {
    if (target.kind === 'thevenin' || target.kind === 'norton' || target.kind === 'maxpower') {
      let P: string, Q: string, load: string | undefined;
      if (target.el) {
        const b = branch(target.el);
        if (!b) return { error: 'Choose the load again in "What to find".' };
        P = b.n1;
        Q = b.n2;
        load = b.id;
      } else {
        const p = nodeOf(target.p), q = nodeOf(target.q);
        if (!p || !q) return { error: 'Choose a load, or two terminal nodes.' };
        P = p;
        Q = q;
      }
      const out = generalThevenin(net, P, Q, load, target.kind, o);
      if (out.error) return { error: out.error };
      steps = out.steps;
      answers = out.answers;
    } else if (target.kind === 'req') {
      const P = nodeOf(target.p), Q = nodeOf(target.q);
      if (!P || !Q) return { error: 'Choose the two nodes.' };
      const passive = net.branches.filter((b) => b.type !== 'V' && b.type !== 'I');
      const kind = passive.length && passive.every((b) => b.type === 'C') ? 'C' : passive.length && passive.every((b) => b.type === 'L') ? 'L' : null;
      if (kind) {
        const sp = reduceSP(passive, P, Q, net.names, { kind, deltaY: true });
        if (sp.req !== null) {
          const word = kind === 'C' ? 'capacitance' : 'inductance';
          steps = [{ title: `Look only at the ${kind === 'C' ? 'capacitors' : 'inductors'}`, text: `To find the equivalent ${word} between node ${nm(P)} and node ${nm(Q)}, combine them step by step. ${kind === 'C' ? 'Remember the rules are swapped compared with resistors: capacitors in **parallel add**, in **series** they combine like resistors in parallel.' : 'Inductors combine exactly like resistors: **series add**, parallel is product ÷ sum.'}` }, ...sp.steps];
          answers = [{ label: `${kind}_{${nm(P)}${nm(Q)}}`, value: sp.req, unit: kind === 'C' ? 'F' : 'H', note: `equivalent ${word}` }];
          if (ac) {
            const z = kind === 'C' ? cx(0, -1 / (omega * sp.req)) : cx(0, omega * sp.req);
            steps.push({ title: 'Impedance at this frequency', math: [kind === 'C' ? `Z = \\frac{1}{j\\omega C_{eq}} = ${texRect(z)}\\,\\Omega` : `Z = j\\omega L_{eq} = ${texRect(z)}\\,\\Omega`] });
            answers.push({ label: `Z_{${nm(P)}${nm(Q)}}`, value: abs(z), unit: 'Ω', text: `${fmtRect(z)} Ω` });
          }
          throw new DoneSignal();
        }
      }
      const off: GenOpts = { ...o, source: (b) => (b.type === 'V' || b.type === 'I') && !b.id.startsWith('__') ? ZERO : undefined };
      const out = generalNodalSteps(net, { ...off, extra: [{ id: '__test', label: 'Itest', type: 'I', value: 1, n1: P, n2: Q }] }, { intro: 'All independent sources off; a 1 A test current is pushed into the first node and taken out of the second.' });
      const zeq = sub(out.res.v[P], out.res.v[Q]);
      steps = [{ title: 'Test-source method', text: `$${ac ? 'Z' : 'R'}_{eq} = V_{test}/1\\,\\text{A}$ (details inside).`, sub: out.steps, math: [`${ac ? 'Z' : 'R'}_{eq} = ${ac ? texPhasor(zeq) + '\\,\\Omega' : texEng(zeq.re, 'Ω')}`] }];
      answers = [{ label: `${ac ? 'Z' : 'R'}_{${nm(P)}${nm(Q)}}`, value: ac ? abs(zeq) : zeq.re, unit: 'Ω', text: ac ? `${fmtRect(zeq)} Ω (${fmtPolar(zeq, 'Ω')})` : undefined }];
    } else if (m === 'series-parallel') {
      const ids = target.kind === 'all' ? ('all' as const) : elTarget ? [elTarget.id] : [];
      const out = capNetworkSteps(net, full, ids, want);
      if (out) {
        steps = out.steps;
        answers = out.answers;
      } else {
        notes.push('These capacitors do not reduce by series/parallel steps alone, so nodal analysis with charge conservation is used.');
        m = 'nodal';
        why = 'Nodal analysis with **charge conservation** at nodes joined only by capacitors works for any capacitor network.';
      }
    } else if (m === 'superposition') {
      const st: SupTarget = target.kind === 'nodeVoltage' ? { kind: 'nodeVoltage', node: nodeOf(target.node) } : { kind: target.kind as SupTarget['kind'], el: (target as { el: string }).el };
      if (st.kind === 'nodeVoltage' && !st.node) return { error: 'Choose a node.' };
      const out = generalSuperposition(net, st, o, settings);
      if (out.error) return { error: out.error };
      steps = out.steps;
      answers = out.answers;
    } else if (m === 'thevenin' || m === 'norton') {
      const b = elTarget!;
      const out = generalThevenin(net, b.n1, b.n2, b.id, m, o);
      if (out.error) {
        notes.push(`${METHOD_INFO[m].short} is not suitable here: ${out.error} Using nodal analysis.`);
        m = 'nodal';
      } else {
        steps = out.steps;
        answers = out.answers;
        const zl = impedanceOf(b, o)!;
        const iL = div(out.vth, add(out.zth, zl));
        if (target.kind === 'voltage') answers.push({ label: `V_{${b.label}}`, value: ac ? abs(mul(iL, zl)) : Math.abs(mul(iL, zl).re), unit: 'V', text: ac ? fmtQ(mul(iL, zl), 'V', true) : undefined });
      }
    }
    if (m === 'nodal' && target.kind !== 'req' && target.kind !== 'thevenin' && target.kind !== 'norton' && target.kind !== 'maxpower') {
      const out = generalNodalSteps(net, o);
      steps = out.steps;
      const ids = target.kind === 'all' ? [] : elTarget ? [elTarget.id] : [];
      if (ids.length) {
        const e = elementSteps(net, out.res, o, ids, want);
        steps.push(...e.steps);
        answers = e.answers;
      }
      if (target.kind === 'nodeVoltage') {
        const n = nodeOf(target.node);
        if (!n) return { error: 'Choose a node in "What to find".' };
        const vn = out.res.v[n] ?? ZERO;
        answers = [{ label: `V_{${nm(n)}}`, value: ac ? abs(vn) : vn.re, unit: 'V', text: ac ? fmtQ(vn, 'V', true) : undefined, note: ac ? `v(t) = ${timeTex(vn, omega).replace(/\\cos/, 'cos').replace(/\^\\circ/g, '°').replace(/\\/g, '')} V` : 'measured from the reference node 0' }];
      }
    }
  } catch (e) {
    if (e instanceof GenError) return { error: e.message };
    if (!(e instanceof DoneSignal)) throw e;
  }

  // ---- AC extras: resonance, frequency response, power factor, three-phase
  if (ac && !mixed && (target.kind === 'all' || target.kind === 'current' || target.kind === 'voltage' || target.kind === 'power' || target.kind === 'nodeVoltage')) {
    try {
      const ex = acExtras({ net, full, o, settings, target, node: target.kind === 'nodeVoltage' ? nodeOf(target.node) : undefined, nm });
      steps.push(...ex.steps);
      answers.push(...ex.answers);
    } catch (e) {
      if (!(e instanceof GenError)) throw e;
    }
  }

  // ---- power balance
  if (target.kind !== 'req' && !mixed) {
    const ps = net.branches.map((b) => full.p[b.id] ?? ZERO);
    const absorbedP = ps.filter((p) => p.re > 1e-12).reduce((s, p) => s + p.re, 0);
    const deliveredP = -ps.filter((p) => p.re < -1e-12).reduce((s, p) => s + p.re, 0);
    if (absorbedP > 1e-12 || deliveredP > 1e-12) {
      const tot = ps.reduce((s, p) => add(s, p), ZERO);
      steps.push({
        title: ac ? 'Check: complex power balance' : 'Check: power balance',
        kind: 'check',
        text: ac ? 'Tellegen\'s theorem: the complex power absorbed by all elements adds up to zero (P and Q both balance).' : 'The power delivered by the sources equals the power absorbed by everything else.',
        math: [ac ? `\\sum S = ${texRect(tot)} \\approx 0 \\;${abs(tot) < 1e-6 * Math.max(1, absorbedP) ? '\\checkmark' : '\\times'}` : `P_{delivered} = ${texEng(deliveredP, 'W')} \\qquad P_{absorbed} = ${texEng(absorbedP, 'W')} \\qquad ${Math.abs(deliveredP - absorbedP) < 1e-6 * Math.max(1, deliveredP) ? '\\checkmark' : '\\times'}`],
      });
    }
  }

  const r = full;
  const valueText = (b: NetBranch) => {
    const el = b.el;
    if (b.type in UNIT) return fmtEng(b.value, UNIT[b.type]) + (ac && el?.phase ? ` ∠${el.phase}°` : '');
    if (b.type === 'E' || b.type === 'G' || b.type === 'H' || b.type === 'F') return `gain ${fmtNum(b.value)}`;
    if (b.type === 'SW') return el?.closed ? 'closed' : 'open';
    if (b.type === 'XF') return (el?.xmode ?? 'ideal') === 'ideal' ? `${fmtNum(b.value)}:1` : `L1=${fmtEng(b.value, 'H')}`;
    return '';
  };
  const table: TableRow[] = net.branches.map((b) => ({
    id: b.id,
    label: b.label,
    type: b.type,
    value: b.value,
    valueText: valueText(b),
    from: nm(b.n1),
    to: b.type === 'OA' ? `${nm(b.n2)} | out ${nm(b.n3!)}` : nm(b.n2),
    voltage: r.vab[b.id].re,
    current: r.i[b.id].re,
    power: r.p[b.id].re,
    vText: b.type === 'OA' ? fmtQ(r.v2[b.id], 'V', ac) : fmtQ(r.vab[b.id], 'V', ac),
    iText: b.type === 'OA' ? fmtQ(r.i2[b.id], 'A', ac) : fmtQ(r.i[b.id], 'A', ac),
    pText: ac ? `${fmtRect(r.p[b.id])} VA` : `${fmtEng(Math.abs(r.p[b.id].re), 'W')} ${Math.abs(r.p[b.id].re) < 1e-12 ? '' : r.p[b.id].re > 0 ? 'absorbed' : 'delivered'}`,
  }));
  const nodeVoltages = netlist.nodeInfo.filter((n) => !n.isRef).map((n) => ({ name: n.name, value: r.v[n.id]?.re ?? 0, text: fmtQ(r.v[n.id] ?? ZERO, 'V', ac) }));
  return {
    solution: {
      method: m,
      methodName: m === 'nodal' ? (ac ? 'Nodal analysis with phasors (MNA)' : 'Modified nodal analysis') : m === 'series-parallel' && capOnly ? 'Capacitor combination (series-parallel)' : target.kind === 'maxpower' ? 'Maximum power transfer (via Thevenin)' : METHOD_INFO[m].name,
      why,
      steps,
      answers,
      table,
      nodeVoltages,
      warnings: [...notes, ...warnings],
      domainLabel: ac ? `AC · ω = ${fmtNum(omega)} rad/s (f = ${fmtNum(omega / (2 * Math.PI))} Hz)${mixed ? ' · mixed frequencies' : ''}` : 'DC',
      tableNote: ac
        ? `Phasors are ${settings.rms ? 'RMS' : 'peak'} values in magnitude∠angle form (cosine reference). Current is positive from → to through the element; S = ${settings.rms ? '' : '½·'}V·I* is the complex power absorbed.${mixed ? ' The table shows the response to the sources at the main frequency only.' : ''}`
        : undefined,
    },
  };
}

export { scale, texPolar, polar };

/** Internal: a branch of the solver finished early with its own steps. */
class DoneSignal extends Error {}
