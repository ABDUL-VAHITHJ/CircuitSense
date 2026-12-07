import type { Network } from '../model/netlist';
import { fmtEng, fmtNum, texEng } from '../model/units';
import { texLabel } from './expr';
import { solveMna } from './mna';
import { nodalSteps } from './nodal';
import { deactivate, reduceSP } from './seriesParallel';
import type { Answer, Step } from './types';

export interface TheveninOut {
  steps: Step[];
  answers: Answer[];
  vth: number;
  rth: number;
  error?: string;
}

/** Remove nodes/branches that are not connected to the reference any more. */
function prune(net: Network): Network {
  const seen = new Set([net.ref]);
  let grow = true;
  while (grow) {
    grow = false;
    for (const b of net.branches)
      if (seen.has(b.n1) !== seen.has(b.n2)) {
        seen.add(b.n1);
        seen.add(b.n2);
        grow = true;
      }
  }
  return { ...net, nodes: net.nodes.filter((n) => seen.has(n)), branches: net.branches.filter((b) => seen.has(b.n1)) };
}

/**
 * Thevenin / Norton equivalent seen from terminals P (a, "+") and Q (b).
 * If `loadId` is given, that resistor is removed first and its current is found at the end.
 */
export function theveninSteps(net: Network, P: string, Q: string, loadId: string | undefined, norton: boolean): TheveninOut {
  const steps: Step[] = [];
  const answers: Answer[] = [];
  const load = loadId ? net.branches.find((b) => b.id === loadId) : undefined;
  const nm = (n: string) => (n === net.ref ? '0' : net.names[n]);
  const fail = (error: string): TheveninOut => ({ steps, answers, vth: NaN, rth: NaN, error });
  if (P === Q) return fail('The two terminals are the same node, so there is nothing to find. Pick two different nodes.');

  let net2: Network = load ? { ...net, branches: net.branches.filter((b) => b.id !== load.id) } : net;
  net2 = prune(net2);
  const term = `a\\text{-}b`;
  steps.push({
    title: load ? `Remove the load ${load.label}` : 'Mark the terminals',
    text: load
      ? `Take ${load.label} out of the circuit and call its two ends **a** (node ${nm(P)}) and **b** (node ${nm(Q)}). Everything else is replaced by one source and one resistor: that is Thevenin's theorem.`
      : `The terminals are **a** = node ${nm(P)} and **b** = node ${nm(Q)}. Thevenin's theorem says everything seen from a-b behaves like one voltage source $V_{th}$ in series with one resistor $R_{th}$.`,
    highlight: load ? [load.id] : undefined,
    tip: norton ? "Norton is the twin of Thevenin: a current source $I_N = V_{th}/R_{th}$ in parallel with $R_N = R_{th}$." : 'Recipe: (1) open-circuit voltage → V_th, (2) turn sources off and look back in → R_th, (3) put the load back.',
  });
  if (!net2.nodes.includes(P) || !net2.nodes.includes(Q))
    return fail(`After removing ${load?.label ?? 'the load'}, terminal ${!net2.nodes.includes(P) ? 'a' : 'b'} is not connected to the rest of the circuit, so the Thevenin equivalent is undefined (open circuit).`);

  try {
    solveMna(net2);
  } catch {
    return fail(
      `After removing ${load?.label ?? 'the load'}, a current source has no closed path (it was in series with the load), so the open-circuit voltage would be infinite. ` +
        (load ? `In this case the current through ${load.label} is simply fixed by that current source.` : 'Pick different terminals.'),
    );
  }

  // ---- V_th
  const hasSource = net2.branches.some((b) => b.type !== 'R' && b.value !== 0);
  let vth = 0;
  if (hasSource) {
    const nodal = nodalSteps(net2, { refNote: 'With the load removed, no current flows into terminals a-b.' });
    const vp = nodal.v[P] ?? 0, vq = nodal.v[Q] ?? 0;
    vth = vp - vq;
    const check = solveMna(net2);
    vth = check.v[P] - check.v[Q];
    steps.push({
      title: 'Step 1: Open-circuit voltage $V_{th}$',
      text: `With a-b open, find the voltage between a and b. Here we use nodal analysis on the remaining circuit (open the details to see every equation).`,
      sub: nodal.steps,
      math: [`V_{th} = V_{${term}} = ${Q === net.ref ? `V_{${nm(P)}}` : `V_{${nm(P)}} - V_{${nm(Q)}}`} = ${Q === net.ref ? fmtNum(vp) : `${fmtNum(vp)} - ${vq < 0 ? `(${fmtNum(vq)})` : fmtNum(vq)}`} = ${texEng(vth, 'V')}`],
    });
  } else {
    steps.push({ title: 'Step 1: Open-circuit voltage $V_{th}$', text: 'There are no independent sources left, so $V_{th} = 0$.', math: ['V_{th} = 0'] });
  }

  // ---- R_th
  const passive = deactivate(net2);
  const p2 = passive.repOf[P], q2 = passive.repOf[Q];
  const srcIds = net2.branches.filter((b) => b.type !== 'R').map((b) => b.id);
  const sp = reduceSP(
    passive.branches.filter((b) => b.type === 'R'),
    p2,
    q2,
    passive.names,
  );
  let rth: number;
  const rSteps: Step[] = [];
  if (sp.req !== null) {
    rth = sp.req;
    rSteps.push(...sp.steps);
  } else {
    // bridge-type network: use a 1 A test source
    const test: Network = {
      ...passive,
      branches: [...passive.branches, { id: '__test', label: 'Itest', type: 'I', value: 1, n1: p2, n2: q2 }],
    };
    const nodal = nodalSteps(test, { refNote: 'A 1 A test current source is pushed into terminal a.' });
    const sol = solveMna(test);
    rth = sol.v[p2] - sol.v[q2];
    rSteps.push({
      title: 'Not a simple series-parallel network',
      text: 'These resistors form a bridge, so we cannot just combine them in series/parallel. Trick: connect a **1 A test current source** into terminal a and find the voltage it creates. Then $R_{th} = V_{test} / 1\\,\\text{A}$.',
      sub: nodal.steps,
      math: [`R_{th} = \\frac{V_{test}}{1\\,\\text{A}} = ${texEng(rth, 'Ω')}`],
    });
  }
  steps.push({
    title: 'Step 2: Thevenin resistance $R_{th}$',
    text: `Turn off every independent source: **voltage source → short circuit (wire)**, **current source → open circuit (remove)**. Then find the resistance looking into a-b.`,
    highlight: srcIds,
    sub: rSteps,
    math: [`R_{th} = ${texEng(rth, 'Ω')}`],
  });

  if (!norton) {
    steps.push({
      title: 'Thevenin equivalent circuit',
      text: `The whole circuit (as seen from a-b) is now just $V_{th}$ in series with $R_{th}$.`,
      figure: { type: 'thevenin', vth, rth, rl: load?.value, loadLabel: load?.label },
      math: [`V_{th} = ${texEng(vth, 'V')}, \\qquad R_{th} = ${texEng(rth, 'Ω')}`],
    });
    answers.push({ label: 'V_{th}', value: vth, unit: 'V', note: `terminal a (node ${nm(P)}) is + when positive` });
    answers.push({ label: 'R_{th}', value: rth, unit: 'Ω' });
  } else {
    const iN = rth === 0 ? Infinity : vth / rth;
    steps.push({
      title: 'Norton equivalent circuit',
      text: `Norton current = short-circuit current between a and b. Using source transformation it equals $V_{th}/R_{th}$. $R_N$ is the same as $R_{th}$.`,
      math: [`I_N = \\frac{V_{th}}{R_{th}} = \\frac{${fmtNum(vth)}}{${fmtNum(rth)}} = ${texEng(iN, 'A')}`, `R_N = R_{th} = ${texEng(rth, 'Ω')}`],
      figure: { type: 'norton', in: iN, rn: rth, rl: load?.value, loadLabel: load?.label },
    });
    answers.push({ label: 'I_N', value: iN, unit: 'A', note: 'arrow points toward terminal a' });
    answers.push({ label: 'R_N', value: rth, unit: 'Ω' });
  }

  if (load) {
    const RL = load.value;
    const iL = vth / (rth + RL);
    const L = texLabel(load.label);
    const math = norton
      ? [`I_{${load.label}} = I_N \\times \\frac{R_N}{R_N + ${L}} = ${fmtNum(vth / rth)} \\times \\frac{${fmtNum(rth)}}{${fmtNum(rth)} + ${fmtNum(RL)}} = ${texEng(iL, 'A')}`]
      : [`I_{${load.label}} = \\frac{V_{th}}{R_{th} + ${L}} = \\frac{${fmtNum(vth)}}{${fmtNum(rth)} + ${fmtNum(RL)}} = ${texEng(iL, 'A')}`];
    math.push(`V_{${load.label}} = I_{${load.label}} \\times ${L} = ${texEng(iL * RL, 'V')}, \\qquad P_{${load.label}} = I^2 ${L} = ${texEng(iL * iL * RL, 'W')}`);
    steps.push({
      title: `Step 3: Put ${load.label} back`,
      text: norton ? 'Connect the load across the Norton source; the current divides between $R_N$ and the load.' : 'Connect the load to the Thevenin circuit: it is now a single loop, so Ohm\'s law gives the current directly.',
      math,
      highlight: [load.id],
      tip: isFinite(rth) && rth > 0 ? `Maximum power transfer: the load would get the most power if ${load.label} = R_th = ${fmtNum(rth)} Ω. Then P_max = V_th² / (4 R_th) = ${fmtEng((vth * vth) / (4 * rth), "W")}.` : undefined,
    });
    answers.push({ label: `I_{${load.label}}`, value: Math.abs(iL), unit: 'A', note: Math.abs(iL) < 1e-12 ? undefined : `flows from node ${iL > 0 ? nm(P) : nm(Q)} to node ${iL > 0 ? nm(Q) : nm(P)} through ${load.label}` });
  }
  return { steps, answers, vth, rth };
}
