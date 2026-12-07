import type { Netlist } from './netlist';
import type { AnalysisSettings, Circuit, Method, Target } from './types';
import { DOMAIN_INFO, METHOD_INFO, TARGET_INFO } from './types';
import { fmtEng } from './units';
import type { Solution, Step } from '../solver/types';

/** Plain-text netlist for the chat tutor. */
export function describeCircuit(circuit: Circuit, nl: Netlist): string {
  const n = (id: string) => nl.network.names[id] ?? id;
  const lab = (id?: string) => circuit.elements.find((e) => e.id === id)?.label ?? '?';
  const lines = nl.network.branches.map((b) => {
    const el = b.el;
    switch (b.type) {
      case 'R':
        return `${b.label} = ${fmtEng(b.value, 'Ω')} between node ${n(b.n1)} and node ${n(b.n2)}`;
      case 'C':
        return `${b.label} = ${fmtEng(b.value, 'F')} capacitor between node ${n(b.n1)} and node ${n(b.n2)}`;
      case 'L':
        return `${b.label} = ${fmtEng(b.value, 'H')} inductor between node ${n(b.n1)} and node ${n(b.n2)}`;
      case 'V':
        return `${b.label} = ${fmtEng(b.value, 'V')}${el?.phase ? ` ∠${el.phase}°` : ''}${el?.freq !== undefined ? ` at ${el.freq} Hz` : ''}${el?.step ? ' (step at t=0)' : ''} voltage source, + terminal at node ${n(b.n1)}, − terminal at node ${n(b.n2)}`;
      case 'I':
        return `${b.label} = ${fmtEng(b.value, 'A')}${el?.phase ? ` ∠${el.phase}°` : ''}${el?.step ? ' (step at t=0)' : ''} current source, arrow points from node ${n(b.n2)} into node ${n(b.n1)}`;
      case 'E':
      case 'H':
        return `${b.label}: dependent voltage source = ${b.value} × ${b.type === 'E' ? 'voltage across' : 'current through'} ${lab(el?.ctrl)}, + at node ${n(b.n1)}, − at node ${n(b.n2)}`;
      case 'G':
      case 'F':
        return `${b.label}: dependent current source = ${b.value} × ${b.type === 'G' ? 'voltage across' : 'current through'} ${lab(el?.ctrl)}, arrow from node ${n(b.n2)} into node ${n(b.n1)}`;
      case 'D':
        return `${b.label}: ideal diode${b.value ? ` (${b.value} V drop)` : ''}, anode node ${n(b.n1)}, cathode node ${n(b.n2)}`;
      case 'SW':
        return `${b.label}: switch between node ${n(b.n1)} and node ${n(b.n2)}, ${el?.closed ? 'closed' : 'open'} for t ≥ 0${el?.before !== undefined && el.before !== el.closed ? `, ${el.before ? 'closed' : 'open'} before t = 0` : ''}`;
      case 'SC':
        return `${b.label}: short circuit between node ${n(b.n1)} and node ${n(b.n2)}`;
      case 'OC':
        return `${b.label}: open-circuit terminals between node ${n(b.n1)} and node ${n(b.n2)}`;
      case 'OA':
        return `${b.label}: ideal op-amp, − input node ${n(b.n1)}, + input node ${n(b.n2)}, output node ${n(b.n3!)}`;
      case 'XF':
        return `${b.label}: ${(el?.xmode ?? 'ideal') === 'ideal' ? `ideal transformer ${b.value}:1` : `coupled coils L1=${b.value} H, L2=${el?.L2} H, M=${el?.M} H`}, primary dot node ${n(b.n1)} / node ${n(b.n2)}, secondary dot node ${n(b.n3!)} / node ${n(b.n4!)}`;
    }
  });
  const nodes = nl.nodeInfo.map((x) => (x.isRef ? '0 (reference/ground)' : x.name)).join(', ');
  return `Nodes: ${nodes}\n${lines.join('\n')}${circuit.elements.length ? '' : '\n(empty circuit)'}`;
}

export function describeTarget(t: Target, circuit: Circuit, nl: Netlist): string {
  const lab = (id?: string) => circuit.elements.find((e) => e.id === id)?.label ?? '?';
  const node = (k?: string) => (k ? nl.network.names[nl.pointToNode.get(k) ?? ''] ?? '?' : '?');
  switch (t.kind) {
    case 'all':
      return TARGET_INFO.all;
    case 'current':
    case 'voltage':
    case 'power':
      return `${TARGET_INFO[t.kind]}: ${lab(t.el)}`;
    case 'nodeVoltage':
      return `Voltage at node ${node(t.node)}`;
    case 'thevenin':
    case 'norton':
      return `${TARGET_INFO[t.kind]} ${t.el ? `seen by load ${lab(t.el)}` : `between nodes ${node(t.p)} and ${node(t.q)}`}`;
    case 'req':
      return `Equivalent resistance between nodes ${node(t.p)} and ${node(t.q)}`;
    case 'maxpower':
      return `Maximum power transfer ${t.el ? `to load ${lab(t.el)}` : `between nodes ${node(t.p)} and ${node(t.q)}`}`;
  }
}

export function describeSettings(t: Target, m: Method, circuit: Circuit, nl: Netlist, a?: AnalysisSettings): string {
  const dom = a ? ` Analysis: ${DOMAIN_INFO[a.domain].name}${a.domain === 'ac' ? ` at ${a.freq} ${a.freqUnit}` : ''}.` : '';
  return `Find: ${describeTarget(t, circuit, nl)}. Method: ${METHOD_INFO[m].name}.${dom}`;
}

const stepText = (s: Step, depth = 0): string => {
  const pad = '  '.repeat(depth);
  return [
    `${pad}- ${s.title}`,
    s.text ? `${pad}  ${s.text.replace(/\n/g, ` `)}` : '',
    ...(s.math ?? []).map((m) => `${pad}  $$ ${m}`),
    ...(s.sub ?? []).map((x) => stepText(x, depth + 2)),
  ]
    .filter(Boolean)
    .join('\n');
};

export function describeSolution(s: Solution): string {
  return [
    `Method used: ${s.methodName}. Why: ${s.why}`,
    ...s.steps.map((x, i) => `Step ${i + 1}:\n${stepText(x)}`),
    `Answers: ${s.answers.map((a) => `${a.label} = ${a.text ?? `${a.value} ${a.unit}`}${a.note ? ` (${a.note})` : ''}`).join('; ')}`,
    `Node voltages: ${s.nodeVoltages.map((n) => `V_${n.name} = ${n.text ?? `${n.value.toFixed(4)} V`}`).join(', ')}`,
  ].join('\n');
}
