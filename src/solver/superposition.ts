import type { Network } from '../model/netlist';
import { fmtNum, texEng } from '../model/units';
import { texLabel } from './expr';
import { solveMna } from './mna';
import { nodalSteps } from './nodal';
import { deactivate, expandTree, leafFlows, reduceSP } from './seriesParallel';
import type { Answer, Step } from './types';

export type SPTarget =
  | { kind: 'current' | 'voltage' | 'power'; el: string }
  | { kind: 'nodeVoltage'; node: string };

const primes = ["'", "''", "'''"];
const prime = (k: number) => (k < 3 ? primes[k] : `^{(${k + 1})}`);

export function superpositionSteps(net: Network, target: SPTarget): { steps: Step[]; answers: Answer[]; error?: string } {
  const steps: Step[] = [];
  const answers: Answer[] = [];
  const sources = net.branches.filter((b) => b.type !== 'R');
  const nm = (n: string) => (n === net.ref ? '0' : net.names[n]);
  const el = target.kind !== 'nodeVoltage' ? net.branches.find((b) => b.id === target.el) : undefined;
  if (target.kind !== 'nodeVoltage' && !el) return { steps, answers, error: 'Pick the element you want to find.' };
  if (el && el.type !== 'R') return { steps, answers, error: 'Superposition here works for resistor currents/voltages and node voltages. Pick a resistor or a node.' };

  // what we superpose: current a->b through el (for current/power), V(a)-V(b) for voltage, node voltage
  const qty = target.kind === 'nodeVoltage' ? 'V' : target.kind === 'voltage' ? 'V' : 'I';
  const symBase = target.kind === 'nodeVoltage' ? `V_{${nm(target.node)}}` : `${qty}_{${el!.label}}`;
  const unit = qty === 'V' ? 'V' : 'A';
  const dirNote = el ? (qty === 'I' ? `current from node ${nm(el.n1)} to node ${nm(el.n2)}` : `node ${nm(el.n1)} relative to node ${nm(el.n2)}`) : '';

  steps.push({
    title: 'Idea of superposition',
    text:
      `In a linear circuit, each independent source contributes separately. Turn on **one source at a time** (others off: voltage source → short, current source → open), find the ${qty === 'I' ? 'current' : 'voltage'}, then **add** the results with signs.` +
      (el ? ` We take the ${dirNote} as positive.` : '') +
      ` This circuit has ${sources.length} source${sources.length === 1 ? '' : 's'}: ${sources.map((s) => s.label).join(', ')}.`,
    tip: target.kind === 'power' ? 'Power is NOT found by adding powers from each source (P depends on I²). Add the currents first, then compute P = I²R.' : undefined,
    highlight: sources.map((s) => s.id),
  });

  const parts: number[] = [];
  sources.forEach((s, k) => {
    const sub = deactivate(net, s.id);
    const sol = solveMna(sub);
    let val: number;
    const repT = target.kind === 'nodeVoltage' ? sub.repOf[target.node] : '';
    if (target.kind === 'nodeVoltage') val = sol.v[repT] ?? 0;
    else if (qty === 'I') val = sol.i[el!.id] ?? 0;
    else val = sol.vab[el!.id] ?? 0;
    parts.push(val);
    const offList = sources.filter((o) => o !== s);
    const sym = `${symBase.replace(/_\{/, `${prime(k)}_{`)}`;
    const subSteps: Step[] = [];
    // try series-parallel (single source) for an element target
    let usedSP = false;
    if (el) {
      const resistors = sub.branches.filter((b) => b.type === 'R');
      const sp = reduceSP(resistors, sub.repOf[s.n1], sub.repOf[s.n2], sub.names);
      if (sp.req !== null && sp.tree && isFinite(sp.req) && sp.req > 0) {
        usedSP = true;
        subSteps.push(...sp.steps);
        const total = s.type === 'V' ? { v: s.value, i: s.value / sp.req } : { i: s.value, v: s.value * sp.req };
        subSteps.push({
          title: s.type === 'V' ? `Current supplied by ${s.label}` : `Voltage across ${s.label}`,
          math: [s.type === 'V' ? `I = \\frac{${fmtNum(s.value)}}{${fmtNum(sp.req)}} = ${texEng(total.i, 'A')}` : `V = ${fmtNum(s.value)} \\times ${fmtNum(sp.req)} = ${texEng(total.v, 'V')}`],
        });
        const ex = expandTree(sp.tree, total, new Set([el.id]));
        subSteps.push(...ex.steps);
        void leafFlows;
      }
    }
    if (!usedSP) {
      const nod = nodalSteps(sub);
      subSteps.push(...nod.steps);
    }
    steps.push({
      title: `Only ${s.label} on`,
      text:
        (offList.length ? `Turn off ${offList.map((o) => `${o.label} (${o.type === 'V' ? 'short' : 'open'})`).join(', ')}. ` : '') +
        (usedSP ? 'Now only one source is left, so simple series-parallel reduction and divider rules are enough.' : 'Solve the simplified circuit (details inside).') +
        (el ? ` Sign check: is the result in our positive direction (${dirNote})?` : ''),
      sub: subSteps,
      math: [`${sym} = ${texEng(val, unit)}`],
      highlight: [s.id, ...(el ? [el.id] : [])],
    });
  });

  const total = parts.reduce((a, b) => a + b, 0);
  const symTot = symBase;
  steps.push({
    title: 'Add the contributions',
    text: 'Add every contribution, keeping its sign.',
    math: [`${symTot} = ${parts.map((_p, k) => symBase.replace(/_\{/, `${prime(k)}_{`)).join(' + ')} = ${parts.map((p) => (p < 0 ? `(${fmtNum(p)})` : fmtNum(p))).join(' + ')} = ${texEng(total, unit)}`],
    highlight: el ? [el.id] : undefined,
  });

  if (target.kind === 'nodeVoltage') answers.push({ label: symBase, value: total, unit: 'V' });
  else if (target.kind === 'current') answers.push({ label: symBase, value: Math.abs(total), unit: 'A', note: Math.abs(total) < 1e-12 ? undefined : `flows from node ${nm(total > 0 ? el!.n1 : el!.n2)} to node ${nm(total > 0 ? el!.n2 : el!.n1)}` });
  else if (target.kind === 'voltage') answers.push({ label: symBase, value: Math.abs(total), unit: 'V', note: Math.abs(total) < 1e-12 ? undefined : `node ${nm(total > 0 ? el!.n1 : el!.n2)} is the + side` });
  else {
    const P = total * total * el!.value;
    steps.push({
      title: `Power in ${el!.label}`,
      text: 'Now use the total current (never add the individual powers).',
      math: [`P_{${el!.label}} = I^2 ${texLabel(el!.label)} = (${fmtNum(total)})^2 \\times ${fmtNum(el!.value)} = ${texEng(P, 'W')}`],
      highlight: [el!.id],
    });
    answers.push({ label: `P_{${el!.label}}`, value: P, unit: 'W', note: 'absorbed' });
  }
  return { steps, answers };
}
