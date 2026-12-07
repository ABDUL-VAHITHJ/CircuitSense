/**
 * Millman's theorem: when a circuit has only two main (essential) nodes A and B and every branch between them
 * is a resistor chain with at most one voltage source, or a current source, then
 *   V_AB = (Σ E_k / R_k + Σ I_k) / Σ (1 / R_k).
 */
import type { NetBranch, Network } from '../model/netlist';
import { fmtNum, texEng } from '../model/units';
import type { Step } from './types';

export interface MillmanBranch {
  ids: string[];
  R: number; // total series resistance (0 for a current-source branch)
  E: number; // EMF pushing toward A (V)
  I: number; // current-source current into A (A)
  isI: boolean;
}

export interface MillmanInfo {
  A: string;
  B: string;
  branches: MillmanBranch[];
}

export function millmanInfo(net: Network): MillmanInfo | null {
  if (!net.branches.every((b) => b.type === 'R' || b.type === 'V' || b.type === 'I')) return null;
  const deg = new Map<string, number>();
  for (const b of net.branches) for (const n of [b.n1, b.n2]) deg.set(n, (deg.get(n) ?? 0) + 1);
  const ess = [...deg.entries()].filter(([, d]) => d >= 3).map(([n]) => n);
  if (ess.length !== 2) return null;
  // put the reference node second when it is one of the two
  let [A, B] = ess;
  if (A === net.ref) [A, B] = [B, A];
  const used = new Set<string>();
  const branches: MillmanBranch[] = [];
  for (const start of net.branches.filter((b) => b.n1 === A || b.n2 === A)) {
    if (used.has(start.id)) continue;
    const chain: NetBranch[] = [];
    let at = A;
    let cur: NetBranch | undefined = start;
    while (cur) {
      chain.push(cur);
      used.add(cur.id);
      const next: string = cur.n1 === at ? cur.n2 : cur.n1;
      at = next;
      if (next === B || next === A) break;
      cur = net.branches.find((b) => !used.has(b.id) && (b.n1 === at || b.n2 === at));
    }
    if (at !== B) return null; // a loop back to A, or a dead end
    const Is = chain.filter((b) => b.type === 'I');
    const Vs = chain.filter((b) => b.type === 'V');
    const R = chain.filter((b) => b.type === 'R').reduce((s, b) => s + b.value, 0);
    if (Is.length > 1 || (Is.length && Vs.length)) return null;
    if (Is.length) {
      const src = Is[0];
      branches.push({ ids: chain.map((b) => b.id), R: 0, E: 0, I: towardA(chain, A, src) ? src.value : -src.value, isI: true });
      continue;
    }
    if (R <= 0) return null; // an ideal voltage source straight across A-B: the voltage is simply known
    let E = 0;
    for (const v of Vs) E += towardA(chain, A, v) ? v.value : -v.value;
    branches.push({ ids: chain.map((b) => b.id), R, E, I: 0, isI: false });
  }
  if (branches.length < 3 || used.size !== net.branches.length) return null;
  if (!branches.some((b) => b.isI || b.E !== 0)) return null;
  return { A, B, branches };
}

/** True when branch b's terminal n1 (V: + side, I: arrow head) is the end nearer to node A in a chain that starts at A. */
function towardA(chain: NetBranch[], A: string, b: NetBranch): boolean {
  let at = A;
  for (const c of chain) {
    if (c === b) return c.n1 === at;
    at = c.n1 === at ? c.n2 : c.n1;
  }
  return false;
}

export function millmanSteps(net: Network, info: MillmanInfo): { steps: Step[]; vab: number; branchI: number[] } {
  const nm = (n: string) => (n === net.ref ? '0' : net.names[n]);
  const { A, B, branches } = info;
  const vRows = branches.filter((b) => !b.isI);
  const iRows = branches.filter((b) => b.isI);
  const num = vRows.reduce((s, b) => s + b.E / b.R, 0) + iRows.reduce((s, b) => s + b.I, 0);
  const den = vRows.reduce((s, b) => s + 1 / b.R, 0);
  const vab = num / den;
  const steps: Step[] = [];
  const ab = B === net.ref ? `V_{${nm(A)}}` : `V_{${nm(A)}${nm(B)}}`;
  steps.push({
    title: "Plan: Millman's theorem",
    text:
      `The circuit has only **two main nodes**, ${nm(A)} and ${nm(B)}, with ${branches.length} branches between them. **Millman's theorem** then gives the voltage between them in one line:\n` +
      `$$${ab} = \\frac{\\sum E_k / R_k + \\sum I_k}{\\sum 1/R_k}$$\n` +
      `Here $E_k$ is the source voltage in branch $k$ (positive when its + side faces node ${nm(A)}), $R_k$ is the total resistance of that branch, and $I_k$ is a current source feeding node ${nm(A)}. It is nodal analysis with a single unknown, already solved.`,
  });
  steps.push({
    title: 'List the branches',
    text: 'Add up the resistances in each branch and note its source:',
    math: branches.map((b, k) =>
      b.isI
        ? `\\text{Branch ${k + 1}: current source } I_{${k + 1}} = ${texEng(b.I, 'A')}\\ \\text{(into ${nm(A)})}`
        : `\\text{Branch ${k + 1}: } R_{${k + 1}} = ${texEng(b.R, 'Ω')},\\quad E_{${k + 1}} = ${texEng(b.E, 'V')}`,
    ),
    highlight: branches.flatMap((b) => b.ids),
  });
  const numTex = [...vRows.map((b) => `\\frac{${fmtNum(b.E)}}{${fmtNum(b.R)}}`), ...iRows.map((b) => fmtNum(b.I))].join(' + ').replace(/\+ -/g, '- ');
  const denTex = vRows.map((b) => `\\frac{1}{${fmtNum(b.R)}}`).join(' + ');
  steps.push({
    title: "Apply Millman's formula",
    math: [`${ab} = \\frac{${numTex}}{${denTex}} = \\frac{${fmtNum(num)}}{${fmtNum(den)}} = ${texEng(vab, 'V')}`],
    kind: 'answer',
  });
  const branchI = branches.map((b) => (b.isI ? b.I : (b.E - vab) / b.R));
  steps.push({
    title: 'Current in each branch',
    text: `Each branch current (flowing toward node ${nm(A)}) follows from Ohm's law: $I_k = (E_k - ${ab}) / R_k$.`,
    math: branches.map((b, k) => (b.isI ? `I_{${k + 1}} = ${texEng(b.I, 'A')}\\ \\text{(set by the source)}` : `I_{${k + 1}} = \\frac{${fmtNum(b.E)} - ${fmtNum(vab)}}{${fmtNum(b.R)}} = ${texEng(branchI[k], 'A')}`)),
    highlight: branches.flatMap((b) => b.ids),
    tip: 'Check: the branch currents into the node add up to zero (KCL).',
  });
  return { steps, vab, branchI };
}
