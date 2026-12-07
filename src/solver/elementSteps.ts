import type { NetBranch, Network } from '../model/netlist';
import { fmtEng, fmtNum, texEng } from '../model/units';
import { texLabel } from './expr';
import type { MnaResult } from './mna';
import { nodeTex } from './nodal';
import type { Answer, Step } from './types';

export type Want = 'current' | 'voltage' | 'power';

const nm = (net: Network, n: string) => (n === net.ref ? '0 (ground)' : net.names[n]);

/** "flows from A to B" for a branch current given a->b */
export function flowText(net: Network, b: NetBranch, iab: number): string {
  if (Math.abs(iab) < 1e-12) return 'no current flows';
  const [from, to] = iab > 0 ? [b.n1, b.n2] : [b.n2, b.n1];
  return `flows from node ${nm(net, from)} to node ${nm(net, to)}`;
}

const valTex = (net: Network, v: Record<string, number>, n: string) => {
  const x = n === net.ref ? 0 : v[n];
  return x < 0 ? `(${fmtNum(x)})` : fmtNum(x);
};

/** Explain how to get current / voltage / power of chosen elements from known node voltages. */
export function elementFromNodeVoltages(
  net: Network,
  v: Record<string, number>,
  mna: MnaResult,
  ids: string[],
  want: Want[],
): { steps: Step[]; answers: Answer[] } {
  const steps: Step[] = [];
  const answers: Answer[] = [];
  for (const id of ids) {
    const b = net.branches.find((x) => x.id === id);
    if (!b) continue;
    const L = texLabel(b.label);
    const vab = (b.n1 === net.ref ? 0 : v[b.n1]) - (b.n2 === net.ref ? 0 : v[b.n2]);
    const math: string[] = [];
    let text = '';
    const iab = mna.i[b.id];
    if (b.type === 'R') {
      const i = vab / b.value;
      text = `Ohm's law: current through a resistor = (voltage at one end − voltage at the other end) ÷ R.`;
      math.push(`V_{${b.label}} = ${nodeTex(net, b.n1)} - ${nodeTex(net, b.n2)} = ${valTex(net, v, b.n1)} - ${valTex(net, v, b.n2)} = ${fmtNum(vab)}\\,\\text{V}`);
      if (want.includes('current') || want.includes('power'))
        math.push(`I_{${b.label}} = \\frac{V_{${b.label}}}{${L}} = \\frac{${fmtNum(vab)}}{${fmtNum(b.value)}} = ${texEng(i, 'A')}`);
      if (want.includes('power'))
        math.push(`P_{${b.label}} = I^2 R = (${fmtNum(i)})^2 \\times ${fmtNum(b.value)} = ${texEng(i * i * b.value, 'W')}\\ \\text{(absorbed)}`);
      if (want.includes('current')) answers.push({ label: `I_{${b.label}}`, value: Math.abs(i), unit: 'A', note: flowText(net, b, i) });
      if (want.includes('voltage'))
        answers.push({ label: `V_{${b.label}}`, value: Math.abs(vab), unit: 'V', note: Math.abs(vab) < 1e-12 ? undefined : `node ${nm(net, vab > 0 ? b.n1 : b.n2)} is the higher (+) side` });
      if (want.includes('power')) answers.push({ label: `P_{${b.label}}`, value: i * i * b.value, unit: 'W', note: 'absorbed (resistors always absorb power)' });
    } else if (b.type === 'V') {
      const out = -iab; // current leaving the + terminal into the circuit
      const others = net.branches.filter((o) => o.id !== b.id && (o.n1 === b.n1 || o.n2 === b.n1) && o.n1 !== o.n2);
      text = `A voltage source's current is not fixed by the source itself, so use **KCL at its + node (${nm(net, b.n1)})**: the current coming out of the + terminal must leave through the other branches at that node.`;
      if (others.every((o) => o.type !== 'V')) {
        const parts: string[] = [];
        const nums: string[] = [];
        for (const o of others) {
          const leavesAtA = o.n1 === b.n1;
          const far = leavesAtA ? o.n2 : o.n1;
          if (o.type === 'R') {
            parts.push(`\\frac{${nodeTex(net, b.n1)} - ${nodeTex(net, far)}}{${fmtNum(o.value)}}`);
            nums.push(`\\frac{${valTex(net, v, b.n1)} - ${valTex(net, v, far)}}{${fmtNum(o.value)}}`);
          } else {
            // current source: current leaving node via it
            const leaving = leavesAtA ? -o.value : o.value;
            parts.push(fmtNum(leaving));
            nums.push(fmtNum(leaving));
          }
        }
        math.push(`I_{${b.label}} = ${parts.join(' + ') || '0'} = ${nums.join(' + ') || '0'} = ${texEng(out, 'A')}`.replace(/\+ -/g, '- '));
      } else {
        math.push(`I_{${b.label}} = ${texEng(out, 'A')}`);
      }
      const pDel = b.value * out;
      if (want.includes('power'))
        math.push(`P_{${b.label}} = V \\times I = ${fmtNum(b.value)} \\times ${fmtNum(out)} = ${texEng(pDel, 'W')}\\ \\text{${pDel >= 0 ? 'delivered' : 'absorbed (it is being charged)'}}`);
      if (want.includes('current'))
        answers.push({ label: `I_{${b.label}}`, value: Math.abs(out), unit: 'A', note: Math.abs(out) < 1e-12 ? undefined : out > 0 ? 'leaves the + terminal' : 'enters the + terminal' });
      if (want.includes('voltage')) answers.push({ label: `V_{${b.label}}`, value: b.value, unit: 'V', note: 'fixed by the source' });
      if (want.includes('power')) answers.push({ label: `P_{${b.label}}`, value: Math.abs(pDel), unit: 'W', note: pDel >= 0 ? 'delivered' : 'absorbed' });
    } else {
      text = `A current source fixes the current (${fmtEng(b.value, 'A')}) but not the voltage across it. Read the voltage from the node voltages: arrow-head side minus tail side.`;
      math.push(`V_{${b.label}} = ${nodeTex(net, b.n1)} - ${nodeTex(net, b.n2)} = ${valTex(net, v, b.n1)} - ${valTex(net, v, b.n2)} = ${fmtNum(vab)}\\,\\text{V}`);
      const pDel = vab * b.value;
      if (want.includes('power'))
        math.push(`P_{${b.label}} = V \\times I = ${fmtNum(vab)} \\times ${fmtNum(b.value)} = ${texEng(pDel, 'W')}\\ \\text{${pDel >= 0 ? 'delivered' : 'absorbed'}}`);
      if (want.includes('current')) answers.push({ label: `I_{${b.label}}`, value: b.value, unit: 'A', note: 'fixed by the source' });
      if (want.includes('voltage')) answers.push({ label: `V_{${b.label}}`, value: Math.abs(vab), unit: 'V', note: Math.abs(vab) < 1e-12 ? undefined : vab > 0 ? 'arrow-head side is +' : 'tail side is +' });
      if (want.includes('power')) answers.push({ label: `P_{${b.label}}`, value: Math.abs(pDel), unit: 'W', note: pDel >= 0 ? 'delivered' : 'absorbed' });
    }
    steps.push({ title: `Find ${want.join(' & ')} for ${b.label}`, text, math, highlight: [b.id] });
  }
  return { steps, answers };
}
