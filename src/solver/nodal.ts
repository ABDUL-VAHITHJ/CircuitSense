import type { Network, NetBranch } from '../model/netlist';
import { fmtNum } from '../model/units';
import { joinTerms, texLabel, type Eq } from './expr';
import { simplifyForDisplay, solveSystemSteps } from './system';
import type { Step } from './types';

export const nodeTex = (net: Network, n: string) => (n === net.ref ? '0' : `V_{${net.names[n]}}`);

interface Groups {
  groupOf: Map<string, string[]>; // node -> its group
  list: string[][];
}

function vGroups(net: Network): Groups {
  const parent = new Map(net.nodes.map((n) => [n, n]));
  const find = (x: string): string => (parent.get(x) === x ? x : find(parent.get(x)!));
  for (const b of net.branches) if (b.type === 'V' && b.n1 !== b.n2) parent.set(find(b.n1), find(b.n2));
  const byRoot = new Map<string, string[]>();
  for (const n of net.nodes) {
    const r = find(n);
    byRoot.set(r, [...(byRoot.get(r) ?? []), n]);
  }
  const groupOf = new Map<string, string[]>();
  for (const g of byRoot.values()) for (const n of g) groupOf.set(n, g);
  return { groupOf, list: [...byRoot.values()] };
}

/** Number of equations nodal analysis needs (unknown node voltages). */
export function nodalUnknownCount(net: Network): number {
  const vCount = net.branches.filter((b) => b.type === 'V' && b.n1 !== b.n2).length;
  return Math.max(0, net.nodes.length - 1 - vCount);
}

export interface NodalOut {
  steps: Step[];
  v: Record<string, number>;
}

export function nodalSteps(net: Network, opts: { refNote?: string } = {}): NodalOut {
  const steps: Step[] = [];
  const name = (n: string) => net.names[n];
  const nonRef = net.nodes.filter((n) => n !== net.ref).sort((a, b) => name(a).localeCompare(name(b), 'en', { numeric: true }));
  const T = (n: string) => nodeTex(net, n);
  const { groupOf, list } = vGroups(net);
  const vsrc = net.branches.filter((b) => b.type === 'V' && b.n1 !== b.n2);

  steps.push({
    title: 'Label the nodes and choose a reference',
    text:
      `A **node** is a point where two or more elements meet (wires joined together count as one node). ` +
      `We call node **0** the reference (ground), so its voltage is $0\\,\\text{V}$. ` +
      (nonRef.length
        ? `The other node${nonRef.length > 1 ? 's are' : ' is'} ${nonRef.map((n) => `**${name(n)}**`).join(', ')}, with voltage${nonRef.length > 1 ? 's' : ''} ${nonRef.map((n) => `$${T(n)}$`).join(', ')} measured from ground.`
        : '') +
      (opts.refNote ? ` ${opts.refNote}` : ''),
    tip: 'Nodal analysis = write KCL (currents leaving a node add up to zero) at each node whose voltage you don\'t know yet.',
  });

  // ---- nodes fixed by voltage sources tied to the reference
  const known: Record<string, number> = { [net.ref]: 0 };
  const refGroup = groupOf.get(net.ref)!;
  if (refGroup.length > 1) {
    const lines: string[] = [];
    const hl: string[] = [];
    const queue = [net.ref];
    const used = new Set<string>();
    while (queue.length) {
      const cur = queue.shift()!;
      for (const b of vsrc) {
        if (used.has(b.id)) continue;
        let other: string | null = null;
        if (b.n1 === cur && known[b.n2] === undefined) other = b.n2;
        if (b.n2 === cur && known[b.n1] === undefined) other = b.n1;
        if (!other) continue;
        used.add(b.id);
        hl.push(b.id);
        if (other === b.n1) {
          known[other] = known[cur] + b.value;
          lines.push(`${T(other)} = ${T(cur)} + ${fmtNum(b.value)} = ${fmtNum(known[other])}\\,\\text{V} \\quad (${texLabel(b.label)}\\text{, + side at ${name(other)}})`);
        } else {
          known[other] = known[cur] - b.value;
          lines.push(`${T(other)} = ${T(cur)} - ${fmtNum(b.value)} = ${fmtNum(known[other])}\\,\\text{V} \\quad (${texLabel(b.label)}\\text{, − side at ${name(other)}})`);
        }
        queue.push(other);
      }
    }
    steps.push({
      title: 'Node voltages we already know',
      text: 'A voltage source connected to the reference (directly or through other voltage sources) fixes the voltage of its other end. These nodes need **no** KCL equation.',
      math: lines,
      highlight: hl,
    });
  }

  // ---- unknown groups
  const unknownGroups = list
    .filter((g) => !g.includes(net.ref))
    .map((g) => g.slice().sort((a, b) => name(a).localeCompare(name(b), 'en', { numeric: true })))
    .sort((a, b) => name(a[0]).localeCompare(name(b[0]), 'en', { numeric: true }));
  const vars = unknownGroups.flat().sort((a, b) => name(a).localeCompare(name(b), 'en', { numeric: true }));
  const tex: Record<string, string> = {};
  for (const n of vars) tex[n] = T(n);

  const finalEqs: Eq[] = [];
  let first = true;
  for (const g of unknownGroups) {
    const inG = new Set(g);
    const isSuper = g.length > 1;
    const raw: string[] = [];
    const eq: Eq = { coef: {}, rhs: 0 };
    let cst = 0;
    const hl: string[] = [];
    for (const x of g) {
      for (const b of net.branches) {
        if (b.n1 === b.n2) continue;
        const atA = b.n1 === x, atB = b.n2 === x;
        if (!atA && !atB) continue;
        const y = atA ? b.n2 : b.n1;
        if (inG.has(y)) continue;
        hl.push(b.id);
        if (b.type === 'R') {
          const g1 = 1 / b.value;
          eq.coef[x] = (eq.coef[x] ?? 0) + g1;
          let other: string;
          if (y === net.ref) other = '';
          else if (known[y] !== undefined) {
            cst -= known[y] * g1;
            other = known[y] < 0 ? ` + ${fmtNum(-known[y])}` : ` - ${fmtNum(known[y])}`;
          } else {
            eq.coef[y] = (eq.coef[y] ?? 0) - g1;
            other = ` - ${T(y)}`;
          }
          raw.push(`+ \\frac{${T(x)}${other}}{${fmtNum(b.value)}}`);
        } else if (b.type === 'I') {
          // current leaves the source at its a-terminal (n1): entering node x if x is n1
          const leaving = atA ? -b.value : b.value;
          cst += leaving;
          raw.push(leaving < 0 ? `- ${fmtNum(-leaving)}` : `+ ${fmtNum(leaving)}`);
        }
      }
    }
    eq.rhs = -cst;
    const title = isSuper ? `KCL at supernode ${g.map(name).join('–')}` : `KCL at node ${name(g[0])}`;
    const simplified = simplifyForDisplay(eq, vars, tex);
    const text = (isSuper
      ? `A voltage source sits between ${g.map((n) => `**${name(n)}**`).join(' and ')} with no path to ground, so we can't easily write the current through it. Treat these nodes together as a **supernode** and write one KCL for the whole group (ignore the source inside). `
      : '') +
      (first
        ? `Add all currents **leaving** ${isSuper ? 'the supernode' : `node ${name(g[0])}`} and set the sum to zero. Through a resistor, current leaving = (voltage here − voltage at the other end) ÷ R. A current source pointing **into** the node counts as negative.`
        : `Same rule: sum of currents leaving ${isSuper ? 'the supernode' : `node ${name(g[0])}`} = 0.`);
    steps.push({
      title,
      text,
      math: [`${joinTerms(raw)} = 0`, ...simplified.lines],
      highlight: [...new Set(hl)],
    });
    first = false;
    finalEqs.push(simplified.eq);

    if (isSuper) {
      // constraint equations from a spanning tree of V sources inside the group
      const cons: string[] = [];
      const reached = new Set([g[0]]);
      const chl: string[] = [];
      let progress = true;
      while (progress) {
        progress = false;
        for (const b of vsrc) {
          if (!inG.has(b.n1)) continue;
          const r1 = reached.has(b.n1), r2 = reached.has(b.n2);
          if (r1 === r2) continue;
          reached.add(b.n1);
          reached.add(b.n2);
          progress = true;
          chl.push(b.id);
          finalEqs.push({ coef: { [b.n1]: 1, [b.n2]: -1 }, rhs: b.value });
          cons.push(`${T(b.n1)} - ${T(b.n2)} = ${fmtNum(b.value)} \\quad (${texLabel(b.label)})`);
        }
      }
      steps.push({
        title: 'Supernode constraint',
        text: 'The voltage source inside the supernode tells us how its node voltages differ (+ side minus − side = source voltage):',
        math: cons,
        highlight: chl,
      });
    }
  }

  const v: Record<string, number> = { ...known };
  if (vars.length) {
    const solved = solveSystemSteps(finalEqs, vars, tex, 'V');
    steps.push(...solved.steps);
    Object.assign(v, solved.values);
  }
  if (nonRef.length) {
    steps.push({
      title: 'Node voltages',
      math: [nonRef.map((n) => `${T(n)} = ${fmtNum(v[n])}\\,\\text{V}`).join(',\\quad ')],
    });
  }
  return { steps, v };
}

export function branchesAt(net: Network, n: string): NetBranch[] {
  return net.branches.filter((b) => b.n1 === n || b.n2 === n);
}
