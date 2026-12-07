/**
 * General circuit engine: Modified Nodal Analysis over complex numbers.
 * Handles every element type (R, C, L, independent and dependent sources, diodes, switches,
 * shorts/opens, ideal op-amps, transformers) in DC, AC (phasor) and transient "companion" modes.
 * It also writes the equations out as textbook steps.
 */
import type { NetBranch, Network } from '../model/netlist';
import { fmtNum, texEng } from '../model/units';
import {
  abs, add, conj, cx, div, J, mul, neg, ONE, polar, scale, solveCx, sub, texFactor, texPhasor, texRect, tidy, ZERO, SingularCxError, isReal, type Cx,
} from './complex';
import { type Eq } from './expr';
import { simplifyForDisplay, solveSystemSteps } from './system';
import type { Step } from './types';

export type GenMode = 'dc' | 'ac' | 'state';

export interface GenOpts {
  mode: GenMode;
  /** angular frequency for 'ac' */
  omega?: number;
  /** switches and step sources: before (t < 0) or after (t ≥ 0) the switching instant. Default after. */
  phase?: 'pre' | 'post';
  /** 'state' mode: capacitor voltages and inductor currents (coupled windings: id#1 / id#2) */
  states?: Record<string, number>;
  /** override the value (phasor) of independent sources; return undefined to keep the normal value */
  source?: (b: NetBranch) => Cx | undefined;
  /** forced diode states (true = conducting). Found automatically when missing. */
  diodes?: Record<string, boolean>;
  /** extra branches (test sources) */
  extra?: NetBranch[];
  /** treat source magnitudes as RMS when computing power */
  rms?: boolean;
}

export interface GenResult {
  v: Record<string, Cx>; // node voltages
  vab: Record<string, Cx>; // V(a) − V(b)
  i: Record<string, Cx>; // current a → b through the element (transformer: primary, into the dot)
  i2: Record<string, Cx>; // transformer secondary current (into the dot), op-amp output current (out of the output pin)
  v2: Record<string, Cx>; // transformer secondary voltage, op-amp output voltage
  p: Record<string, Cx>; // power absorbed (DC: real; AC: complex power S = P + jQ)
  diodes: Record<string, boolean>;
  x: Cx[];
  sys: System;
}

/* ---------------------------------------------------------------- linear expressions */

/** Linear expression: Σ coef[k]·x_k + k0 */
export interface Lin {
  c: Map<number, Cx>;
  k: Cx;
}
const lin = (k: Cx = ZERO): Lin => ({ c: new Map(), k });
const linVar = (i: number, coef: Cx = ONE): Lin => ({ c: new Map([[i, coef]]), k: ZERO });
function linAdd(a: Lin, b: Lin, f: Cx = ONE): Lin {
  const c = new Map(a.c);
  for (const [i, v] of b.c) c.set(i, add(c.get(i) ?? ZERO, mul(v, f)));
  return { c, k: add(a.k, mul(b.k, f)) };
}
const linScale = (a: Lin, f: Cx): Lin => linAdd(lin(), a, f);

export interface Unknown {
  tex: string;
  kind: 'v' | 'i';
  node?: string;
  owner?: string;
}

interface Term {
  lin: Lin; // current LEAVING the node through this element
  tex: string; // term with a leading sign ("+ …" / "- …")
}

export interface Constraint {
  lin: Lin; // = 0
  tex: string;
  why: string;
  owner: string;
}

export interface ChargeEq {
  lin: Lin;
  tex: string;
  nodes: string[];
  caps: string[];
}

export interface System {
  unknowns: Unknown[];
  /** KCL per node; `charge` replaces the row for a node joined to the rest only through capacitors (DC) */
  kcl: { node: string; terms: Term[]; charge?: ChargeEq }[];
  cons: Constraint[];
  ctrl: { sym: string; def: string; lin: Lin }[];
  notes: string[]; // preparation notes (impedances, DC replacements…)
  prep: string[]; // preparation equations
  omega: number;
  mode: GenMode;
  real: boolean;
}

export class GenError extends Error {}

const isVType = (t: string) => t === 'V' || t === 'E' || t === 'H';

/** Phasor / value of an independent source in the given options. */
export function sourceValue(b: NetBranch, o: GenOpts): Cx {
  const over = o.source?.(b);
  if (over) return over;
  const el = b.el;
  if (o.mode === 'state' && o.phase === 'pre' && el?.step) return ZERO;
  if (o.mode === 'dc' && o.phase === 'pre' && el?.step) return ZERO;
  if (o.mode === 'ac') {
    const f = el?.freq;
    if (f !== undefined && Math.abs(2 * Math.PI * f - (o.omega ?? 0)) > 1e-9 * Math.max(1, o.omega ?? 0)) return ZERO;
    return polar(b.value, el?.phase ?? 0);
  }
  return cx(b.value);
}

export function switchClosed(b: NetBranch, o: GenOpts): boolean {
  const el = b.el;
  if (o.phase === 'pre') return !!(el?.before ?? el?.closed);
  return !!el?.closed;
}

/* ---------------------------------------------------------------- DC connectivity helpers */

/** Union-find over the nodes joined by branches that carry current / fix a voltage in this mode. */
function conductingGroups(net: Network, o: GenOpts, capsJoin: boolean) {
  const branches = [...net.branches, ...(o.extra ?? [])];
  const parent = new Map(net.nodes.map((n) => [n, n]));
  const find = (x: string): string => {
    while (parent.get(x) !== x) x = parent.get(x)!;
    return x;
  };
  const join = (a?: string, b?: string) => {
    if (a && b && parent.has(a) && parent.has(b)) parent.set(find(a), find(b));
  };
  const opens: [string, string][] = [];
  for (const b of branches) {
    const open =
      b.type === 'OC' || b.type === 'I' || b.type === 'G' || b.type === 'F' ||
      (b.type === 'SW' && !switchClosed(b, o)) || (b.type === 'D' && !o.diodes?.[b.id]) || (b.type === 'C' && o.mode === 'dc' && !capsJoin);
    if (b.type === 'XF') {
      join(b.n1, b.n2);
      join(b.n3, b.n4);
      opens.push([b.n1, b.n3!]);
    } else if (b.type === 'OA') {
      join(b.n1, b.n2);
      join(b.n3, net.ref);
      opens.push([b.n1, net.ref]);
    } else if (open) opens.push([b.n1, b.n2]);
    else join(b.n1, b.n2);
  }
  return { find, join, opens };
}

/**
 * DC steady state: a group of nodes that touches the rest of the circuit only through capacitors has no
 * DC path, so KCL there reads 0 = 0. Its voltage is fixed by **charge conservation** instead: the capacitors
 * start uncharged, so the total charge on the plates joined in the group stays zero.
 */
function chargeGroups(net: Network, o: GenOpts): { nodes: string[]; caps: NetBranch[] }[] {
  if (o.mode !== 'dc') return [];
  const caps = [...net.branches, ...(o.extra ?? [])].filter((b) => b.type === 'C');
  if (!caps.length) return [];
  const { find } = conductingGroups(net, o, false);
  const refRoot = find(net.ref);
  const groups = new Map<string, string[]>();
  for (const n of net.nodes) {
    const r = find(n);
    if (r === refRoot) continue;
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r)!.push(n);
  }
  // groups joined to each other (and maybe to the reference) through capacitors
  const sup = new Map<string, string>([...groups.keys(), refRoot].map((g) => [g, g]));
  const sf = (x: string): string => {
    while (sup.get(x) !== x) x = sup.get(x)!;
    return x;
  };
  for (const c of caps) {
    const a = find(c.n1), b = find(c.n2);
    if (sup.has(a) && sup.has(b)) sup.set(sf(a), sf(b));
  }
  const skipped = new Set<string>();
  const out: { nodes: string[]; caps: NetBranch[] }[] = [];
  for (const [g, nodes] of [...groups.entries()].sort((x, y) => (net.names[x[1][0]] ?? '').localeCompare(net.names[y[1][0]] ?? '', 'en', { numeric: true }))) {
    const bridging = caps.filter((c) => (find(c.n1) === g) !== (find(c.n2) === g));
    if (!bridging.length) continue;
    // a cluster that never reaches the reference keeps one group free (its absolute level is arbitrary)
    if (sf(g) !== sf(refRoot) && !skipped.has(sf(g))) {
      skipped.add(sf(g));
      continue;
    }
    out.push({ nodes, caps: bridging });
  }
  return out;
}

/* ---------------------------------------------------------------- building the system */

export function buildSystem(net: Network, o: GenOpts): System {
  const omega = o.mode === 'ac' ? o.omega ?? 0 : 0;
  const names = net.names;
  const nodes = net.nodes.filter((n) => n !== net.ref).sort((a, b) => names[a].localeCompare(names[b], 'en', { numeric: true }));
  const unknowns: Unknown[] = nodes.map((n) => ({ tex: `V_{${names[n]}}`, kind: 'v', node: n }));
  const vIdx = new Map(nodes.map((n, i) => [n, i]));
  const V = (n: string): Lin => (n === net.ref ? lin() : linVar(vIdx.get(n)!));
  const VT = (n: string) => (n === net.ref ? '0' : `V_{${names[n]}}`);
  const diffT = (a: string, b: string) => (b === net.ref ? VT(a) : a === net.ref ? `-${VT(b)}` : `${VT(a)} - ${VT(b)}`);
  const vab = (a: string, b: string) => linAdd(V(a), V(b), cx(-1));
  const branches = [...net.branches, ...(o.extra ?? [])];
  const byId = new Map(branches.map((b) => [b.id, b]));
  const kcl = new Map<string, Term[]>(nodes.map((n) => [n, []]));
  const cons: Constraint[] = [];
  const notes: string[] = [];
  const prep: string[] = [];
  const ctrl: System['ctrl'] = [];
  const aux = new Map<string, number>();
  const newAux = (key: string, tex: string, owner: string) => {
    unknowns.push({ tex, kind: 'i', owner });
    aux.set(key, unknowns.length - 1);
    return unknowns.length - 1;
  };
  const leave = (n: string, l: Lin, tex: string) => {
    if (n === net.ref) return;
    kcl.get(n)!.push({ lin: l, tex });
  };
  const sg = (s: string) => (s.startsWith('-') ? `- ${s.slice(1)}` : `+ ${s}`);
  const diodes = o.diodes ?? {};
  let real = o.mode !== 'ac';

  const impedance = (b: NetBranch): Cx | null => {
    if (b.type === 'R') return cx(b.value);
    if (o.mode !== 'ac') return null;
    if (b.type === 'C') return div(ONE, mul(J, cx(omega * b.value)));
    if (b.type === 'L') return mul(J, cx(omega * b.value));
    return null;
  };

  // which elements behave like a 0 V / fixed-voltage branch with an unknown current
  const shortLike = (b: NetBranch): number | null => {
    if (b.type === 'SC') return 0;
    if (b.type === 'SW') return switchClosed(b, o) ? 0 : null;
    if (b.type === 'L' && o.mode === 'dc') return 0;
    if (b.type === 'D') return diodes[b.id] ? b.value || 0 : null;
    return null;
  };

  // pass 1: create aux unknowns so controlling currents can refer to them
  for (const b of branches) {
    if (isVType(b.type) || shortLike(b) !== null || (b.type === 'C' && o.mode === 'state')) newAux(b.id, `I_{${b.label}}`, b.id);
    if (b.type === 'OA') newAux(b.id, `I_{o,${b.label}}`, b.id);
    if (b.type === 'XF') {
      newAux(b.id + '#1', `I_{1,${b.label}}`, b.id);
      newAux(b.id + '#2', `I_{2,${b.label}}`, b.id);
    }
  }

  // controlling quantities
  const ctrlDone = new Set<string>();
  const currentLin = (b: NetBranch, depth = 0): Lin => {
    if (depth > 8) throw new GenError('Dependent sources control each other in a loop that cannot be resolved.');
    if (aux.has(b.id)) return linVar(aux.get(b.id)!);
    if (b.type === 'XF') return linVar(aux.get(b.id + '#1')!);
    const z = impedance(b);
    if (z) return linScale(vab(b.n1, b.n2), div(ONE, z));
    if (b.type === 'L' && o.mode === 'state') return lin(cx(o.states?.[b.id] ?? 0));
    if (b.type === 'I') return lin(neg(sourceValue(b, o)));
    if (b.type === 'G') return linScale(ctrlLin(b, depth + 1), cx(-b.value));
    if (b.type === 'F') return linScale(ctrlLin(b, depth + 1), cx(-b.value));
    return lin(); // open things: C in DC, open switch, OC, diode off
  };
  const ctrlLin = (b: NetBranch, depth = 0): Lin => {
    const c = byId.get(b.el?.ctrl ?? '');
    if (!c) throw new GenError(`${b.label} has no controlling element. Click it and pick one.`);
    const voltage = b.type === 'E' || b.type === 'G';
    return voltage ? vab(c.n1, c.n2) : currentLin(c, depth);
  };
  const ctrlSym = (b: NetBranch): string => {
    const c = byId.get(b.el?.ctrl ?? '')!;
    const voltage = b.type === 'E' || b.type === 'G';
    const sym = `${voltage ? 'v' : 'i'}_{${c.label}}`;
    if (!ctrlDone.has(sym)) {
      ctrlDone.add(sym);
      const l = voltage ? vab(c.n1, c.n2) : currentLin(c);
      let def: string;
      if (voltage) def = `${sym} = ${diffT(c.n1, c.n2)}\\quad\\text{(voltage across ${c.label}, + at node ${names[c.n1]})}`;
      else {
        const z = impedance(c);
        if (aux.has(c.id)) def = `${sym} = I_{${c.label}}\\quad\\text{(current through ${c.label})}`;
        else if (z) def = `${sym} = \\frac{${diffT(c.n1, c.n2)}}{${texRect(z)}}\\quad\\text{(Ohm's law on ${c.label}, from node ${names[c.n1]} to ${names[c.n2]})}`;
        else def = `${sym} = ${texRect(l.k)}`;
      }
      ctrl.push({ sym, def, lin: l });
    }
    return sym;
  };

  const voltageLike = (b: NetBranch) => {
        const fixed = isVType(b.type) ? 0 : shortLike(b);
        if (fixed === null) {
          if (b.type === 'SW') notes.push(`${b.label} is **open**: no current can flow through it.`);
          if (b.type === 'D') notes.push(`${b.label} is assumed **OFF** (open circuit).`);
          return;
        }
        const k = aux.get(b.id)!;
        leave(b.n1, linVar(k), `+ I_{${b.label}}`);
        leave(b.n2, linVar(k, cx(-1)), `- I_{${b.label}}`);
        const d = vab(b.n1, b.n2);
        if (b.type === 'V') {
          const s = sourceValue(b, o);
          if (!isReal(s)) real = false;
          const off = abs(s) === 0 && !!o.source?.(b);
          if (off) notes.push(`${b.label} is turned off: a voltage source becomes a **short circuit** (0 V).`);
          cons.push({ lin: linAdd(d, lin(neg(s))), tex: `${diffT(b.n1, b.n2)} = ${texRect(s)}`, why: off ? `${b.label} turned off (0 V, a short)` : `voltage source ${b.label}${o.mode === 'ac' && !isReal(s) ? ` (phasor ${texPhasor(s)})` : ''}`, owner: b.id });
        } else if (b.type === 'E' || b.type === 'H') {
          const sym = ctrlSym(b);
          cons.push({ lin: linAdd(d, ctrlLin(b), cx(-b.value)), tex: `${diffT(b.n1, b.n2)} = ${fmtNum(b.value)}${sym}`, why: `dependent source ${b.label} (${b.type === 'E' ? 'VCVS' : 'CCVS'})`, owner: b.id });
        } else {
          const why = b.type === 'L' ? `inductor ${b.label} is a **short circuit** in DC steady state` : b.type === 'D' ? `diode ${b.label} assumed **ON**${fixed ? ` (constant ${fmtNum(fixed)} V drop)` : ' (ideal: a short)'}` : b.type === 'SW' ? `switch ${b.label} is closed (a short)` : `short circuit ${b.label}`;
          cons.push({ lin: linAdd(d, lin(cx(-fixed))), tex: `${diffT(b.n1, b.n2)} = ${fmtNum(fixed)}`, why, owner: b.id });
          if (b.type === 'L') notes.push(`${b.label}: in DC steady state an inductor has no voltage across it, so it is a **short circuit**.`);
        }
        };

  // pass 2: stamps
  for (const b of branches) {
    const z = impedance(b);
    if (z) {
      if (b.type === 'C') prep.push(`Z_{${b.label}} = \\frac{1}{j\\omega C} = \\frac{1}{j \\times ${fmtNum(omega)} \\times ${fmtNum(b.value)}} = ${texRect(z)}\\,\\Omega`);
      if (b.type === 'L') prep.push(`Z_{${b.label}} = j\\omega L = j \\times ${fmtNum(omega)} \\times ${fmtNum(b.value)} = ${texRect(z)}\\,\\Omega`);
      const y = div(ONE, z);
      const zt = texRect(z);
      leave(b.n1, linScale(vab(b.n1, b.n2), y), `+ \\frac{${diffT(b.n1, b.n2)}}{${zt}}`);
      leave(b.n2, linScale(vab(b.n2, b.n1), y), `+ \\frac{${diffT(b.n2, b.n1)}}{${zt}}`);
      continue;
    }
    switch (b.type) {
      case 'C':
        if (o.mode === 'dc') notes.push(`${b.label}: in DC steady state a capacitor carries no current, so it is an **open circuit**.`);
        else if (o.mode === 'state') {
          const k = aux.get(b.id)!;
          const vc = o.states?.[b.id] ?? 0;
          leave(b.n1, linVar(k), `+ I_{${b.label}}`);
          leave(b.n2, linVar(k, cx(-1)), `- I_{${b.label}}`);
          cons.push({ lin: linAdd(vab(b.n1, b.n2), lin(cx(-vc))), tex: `${diffT(b.n1, b.n2)} = ${fmtNum(vc)}`, why: `capacitor ${b.label} holds its voltage`, owner: b.id });
        }
        break;
      case 'L':
        if (o.mode === 'state') {
          const il = o.states?.[b.id] ?? 0;
          leave(b.n1, lin(cx(il)), sg(fmtNum(il)));
          leave(b.n2, lin(cx(-il)), sg(fmtNum(-il)));
        } else voltageLike(b);
        break;
      case 'I': {
        const s = sourceValue(b, o);
        if (abs(s) === 0 && o.source?.(b)) {
          if (!b.id.startsWith('__')) notes.push(`${b.label} is turned off: a current source becomes an **open circuit**.`);
          break;
        }
        const st = texFactor(s);
        leave(b.n1, lin(neg(s)), `- ${st}`);
        leave(b.n2, lin(s), `+ ${st}`);
        if (!isReal(s)) real = false;
        break;
      }
      case 'G':
      case 'F': {
        const sym = ctrlSym(b);
        const c = linScale(ctrlLin(b), cx(b.value));
        const g = fmtNum(b.value);
        leave(b.n1, linScale(c, cx(-1)), `- ${g}${sym}`);
        leave(b.n2, c, `+ ${g}${sym}`);
        break;
      }
      case 'OA': {
        const k = aux.get(b.id)!;
        // output current flows out of the op-amp into node n3
        leave(b.n3!, linVar(k, cx(-1)), `- I_{o,${b.label}}`);
        cons.push({
          lin: vab(b.n2, b.n1),
          tex: `${VT(b.n1)} = ${VT(b.n2)}`,
          why: `ideal op-amp ${b.label}: no current into the inputs and a **virtual short** between them (V₊ = V₋)`,
          owner: b.id,
        });
        break;
      }
      case 'XF': {
        const k1 = aux.get(b.id + '#1')!, k2 = aux.get(b.id + '#2')!;
        leave(b.n1, linVar(k1), `+ I_{1,${b.label}}`);
        leave(b.n2, linVar(k1, cx(-1)), `- I_{1,${b.label}}`);
        leave(b.n3!, linVar(k2), `+ I_{2,${b.label}}`);
        leave(b.n4!, linVar(k2, cx(-1)), `- I_{2,${b.label}}`);
        const v1 = vab(b.n1, b.n2), v2 = vab(b.n3!, b.n4!);
        const v1t = diffT(b.n1, b.n2), v2t = diffT(b.n3!, b.n4!);
        if ((b.el?.xmode ?? 'ideal') === 'ideal') {
          const n = b.value;
          cons.push({ lin: linAdd(v1, v2, cx(-n)), tex: `${v1t} = ${fmtNum(n)}\\,(${v2t})`, why: `ideal transformer ${b.label}: $V_1 = n V_2$ with $n = N_1/N_2 = ${fmtNum(n)}$`, owner: b.id });
          cons.push({ lin: linAdd(linVar(k2), linVar(k1, cx(n))), tex: `I_{2,${b.label}} = -${fmtNum(n)}\\,I_{1,${b.label}}`, why: `ideal transformer: $N_1 I_1 + N_2 I_2 = 0$ (both currents into the dots)`, owner: b.id });
        } else {
          const L1 = b.value, L2 = b.el?.L2 ?? 0, M = b.el?.M ?? 0;
          if (o.mode === 'ac') {
            const z1 = cx(0, omega * L1), z2 = cx(0, omega * L2), zm = cx(0, omega * M);
            prep.push(`j\\omega L_1 = ${texRect(z1)},\\quad j\\omega L_2 = ${texRect(z2)},\\quad j\\omega M = ${texRect(zm)}\\ (${b.label})`);
            cons.push({ lin: linAdd(linAdd(v1, linVar(k1), neg(z1)), linVar(k2), neg(zm)), tex: `${v1t} = ${texRect(z1)}\\,I_{1,${b.label}} + ${texRect(zm)}\\,I_{2,${b.label}}`, why: `coupled coils ${b.label} (dot convention): $V_1 = j\\omega L_1 I_1 + j\\omega M I_2$`, owner: b.id });
            cons.push({ lin: linAdd(linAdd(v2, linVar(k1), neg(zm)), linVar(k2), neg(z2)), tex: `${v2t} = ${texRect(zm)}\\,I_{1,${b.label}} + ${texRect(z2)}\\,I_{2,${b.label}}`, why: `$V_2 = j\\omega M I_1 + j\\omega L_2 I_2$`, owner: b.id });
          } else if (o.mode === 'dc') {
            notes.push(`${b.label}: in DC steady state both coils are **short circuits** (no changing flux, so no induced voltage).`);
            cons.push({ lin: v1, tex: `${v1t} = 0`, why: 'primary coil is a short in DC', owner: b.id });
            cons.push({ lin: v2, tex: `${v2t} = 0`, why: 'secondary coil is a short in DC', owner: b.id });
          } else {
            const i1 = o.states?.[b.id + '#1'] ?? 0, i2 = o.states?.[b.id + '#2'] ?? 0;
            cons.push({ lin: linAdd(linVar(k1), lin(cx(-i1))), tex: `I_{1,${b.label}} = ${fmtNum(i1)}`, why: 'coil current is a state variable', owner: b.id });
            cons.push({ lin: linAdd(linVar(k2), lin(cx(-i2))), tex: `I_{2,${b.label}} = ${fmtNum(i2)}`, why: 'coil current is a state variable', owner: b.id });
          }
        }
        break;
      }
      default:
        voltageLike(b);
    }
  }
  // ---- DC: groups of nodes held only by capacitors -> charge conservation
  const charge = new Map<string, ChargeEq>();
  if (o.mode === 'dc') {
    for (const g of chargeGroups(net, o)) {
      const inG = new Set(g.nodes);
      const inj = branches.filter((b) => b.type === 'I' && inG.has(b.n1) !== inG.has(b.n2)).reduce((sum, b) => sum + (inG.has(b.n2) ? 1 : -1) * sourceValue(b, o).re, 0);
      if (Math.abs(inj) > 1e-12)
        throw new GenError(`A current source pushes current into node ${g.nodes.map((n) => names[n]).join('/')} whose only other connections are capacitors. In DC the capacitors would keep charging forever, so there is no steady state. Add a resistor path, or use transient analysis.`);
      const minC = Math.min(...g.caps.map((c) => c.value));
      const exp = Math.floor(Math.log10(minC) / 3) * 3;
      const unitScale = Math.pow(10, exp);
      const prefix: Record<number, string> = { [-15]: 'f', [-12]: 'p', [-9]: 'n', [-6]: '\\mu ', [-3]: 'm', 0: '' };
      const pre = prefix[exp] ?? '';
      let l = lin();
      const parts: string[] = [];
      for (const c of g.caps) {
        const inside = inG.has(c.n1) ? c.n1 : c.n2;
        const other = inside === c.n1 ? c.n2 : c.n1;
        const cv = c.value / unitScale;
        l = linAdd(l, vab(inside, other), cx(cv));
        parts.push(`${fmtNum(cv)}\\,(${diffT(inside, other)})`);
      }
      const eq: ChargeEq = { lin: l, tex: `${parts.join(' + ')} = 0`, nodes: g.nodes, caps: g.caps.map((c) => c.id) };
      if (pre || exp) eq.tex += `\\quad\\text{(C in ${pre.trim() === '\\mu' ? 'µ' : pre}F)}`;
      // replace the KCL row of the first node of the group
      charge.set(g.nodes.slice().sort((a, b) => names[a].localeCompare(names[b], 'en', { numeric: true }))[0], eq);
    }
    // ---- DC: loops made only of inductors (and shorts) -> flux conservation
    const lsets = branches.filter((b) => b.type === 'L' || b.type === 'SC' || (b.type === 'SW' && switchClosed(b, o)));
    const par = new Map<string, string>();
    const f = (x: string): string => {
      if (!par.has(x)) par.set(x, x);
      while (par.get(x) !== x) x = par.get(x)!;
      return x;
    };
    const tree: NetBranch[] = [];
    const ordered = [...lsets.filter((b) => b.type !== 'L'), ...lsets.filter((b) => b.type === 'L')];
    for (const b of ordered) {
      if (f(b.n1) !== f(b.n2)) {
        par.set(f(b.n1), f(b.n2));
        tree.push(b);
        continue;
      }
      if (b.type !== 'L') continue;
      // fundamental loop: chord b (n1 -> n2), then the tree path from n2 back to n1
      const path = treePath(tree, b.n2, b.n1);
      if (!path) continue;
      let l = linVar(aux.get(b.id)!, cx(b.value));
      const tx = [`${fmtNum(b.value)}\\,I_{${b.label}}`];
      for (const { br, forward } of path) {
        if (br.type !== 'L') continue;
        l = linAdd(l, linVar(aux.get(br.id)!, cx((forward ? 1 : -1) * br.value)));
        tx.push(`${forward ? '+' : '-'} ${fmtNum(br.value)}\\,I_{${br.label}}`);
      }
      const k = cons.findIndex((c) => c.owner === b.id);
      if (k >= 0) {
        const loopLs = [b, ...path.map((p) => p.br)].filter((x) => x.type === 'L').map((x) => x.label);
        cons[k] = {
          lin: l,
          tex: `${tx.join(' ')} = 0`,
          why: `inductors ${loopLs.join(', ')} form a loop with no resistance. In DC they are all shorts, so KVL cannot tell how the current splits between them. The total **flux linkage** around the loop ($\\sum L\\,i$) cannot change and started at 0 (no initial current), so it stays 0. This is the inductor version of a current divider: $i_1 : i_2 = L_2 : L_1$`,
          owner: b.id,
        };
        notes.push(`${loopLs.join(' and ')}: inductors in a closed loop share the current by **flux conservation** ($L_1 i_1 = L_2 i_2$ for two in parallel), because in DC they are all shorts.`);
      }
    }
    for (const [n] of charge) {
      const g = charge.get(n)!;
      notes.push(`Node${g.nodes.length > 1 ? 's' : ''} ${g.nodes.map((x) => names[x]).join(', ')} ${g.nodes.length > 1 ? 'are' : 'is'} joined to the rest of the circuit **only through capacitors** (${g.caps.map((c) => byId.get(c)?.label).join(', ')}). In DC no current reaches ${g.nodes.length > 1 ? 'them' : 'it'}, so KCL gives only 0 = 0. Instead use **charge conservation**: the capacitors start uncharged, so the charges on the plates joined here add up to zero, $\\sum C\\,(V_{here} - V_{other}) = 0$. (This is why capacitors in series carry the **same charge**.)`);
    }
  }
  return { unknowns, kcl: nodes.map((n) => ({ node: n, terms: kcl.get(n)!, charge: charge.get(n) })), cons, ctrl, notes, prep, omega, mode: o.mode, real };
}

/** Path through the spanning-forest branches from node a to node b (each step: branch + direction a→b of travel). */
function treePath(tree: NetBranch[], a: string, b: string): { br: NetBranch; forward: boolean }[] | null {
  const prev = new Map<string, { node: string; br: NetBranch; forward: boolean } | null>([[a, null]]);
  const queue = [a];
  while (queue.length) {
    const u = queue.shift()!;
    if (u === b) break;
    for (const br of tree) {
      const next = br.n1 === u ? br.n2 : br.n2 === u ? br.n1 : null;
      if (next === null || prev.has(next)) continue;
      prev.set(next, { node: u, br, forward: br.n1 === u });
      queue.push(next);
    }
  }
  if (!prev.has(b)) return null;
  const out: { br: NetBranch; forward: boolean }[] = [];
  let cur = b;
  while (prev.get(cur)) {
    const p = prev.get(cur)!;
    out.unshift({ br: p.br, forward: p.forward });
    cur = p.node;
  }
  return out;
}

/** The row for one node: KCL, or the charge-conservation equation that replaces it. */
const kclRow = (k: System['kcl'][number]): Lin => k.charge?.lin ?? k.terms.reduce((s, t) => linAdd(s, t.lin), lin());

/* ---------------------------------------------------------------- solving */

function assemble(sys: System): { A: Cx[][]; b: Cx[] } {
  const rows: Lin[] = [...sys.kcl.map(kclRow), ...sys.cons.map((c) => c.lin)];
  const n = sys.unknowns.length;
  const A = rows.map((r) => {
    const row = new Array<Cx>(n).fill(ZERO);
    for (const [i, v] of r.c) row[i] = v;
    return row;
  });
  const b = rows.map((r) => neg(r.k));
  return { A, b };
}

/**
 * Parts of the circuit that hang only on "open" things (an open switch, an open-circuit marker, a capacitor in DC,
 * a current source, a transformer winding…) have no defined voltage. Tie each such part to a neighbour with a
 * tiny conductance: no current flows, so the solution is unchanged, and the floating part simply takes the
 * neighbour's potential.
 */
function floatingLinks(net: Network, o: GenOpts): [string, string][] {
  // capacitors count as joined here: groups held only by capacitors get a charge-conservation equation instead
  const { find, join, opens } = conductingGroups(net, o, true);
  const links: [string, string][] = [];
  for (let guard = 0; guard < net.nodes.length; guard++) {
    const lonely = net.nodes.find((n) => find(n) !== find(net.ref));
    if (!lonely) break;
    const g = find(lonely);
    const bridge = opens.find(([a, b]) => (find(a) === g) !== (find(b) === g) && (find(a) === find(net.ref) || find(b) === find(net.ref)))
      ?? opens.find(([a, b]) => (find(a) === g) !== (find(b) === g));
    const pair: [string, string] = bridge ?? [lonely, net.ref];
    links.push(pair);
    join(pair[0], pair[1]);
  }
  return links;
}

function solveOnce(net: Network, o: GenOpts): GenResult {
  const sys = buildSystem(net, o);
  const { A, b } = assemble(sys);
  const idx = (n: string) => sys.unknowns.findIndex((u) => u.node === n);
  const G = cx(1e-9);
  const links = floatingLinks(net, o);
  for (const [p, q] of links) {
    const i = idx(p), j = idx(q);
    if (i >= 0) A[i][i] = add(A[i][i], G);
    if (j >= 0) A[j][j] = add(A[j][j], G);
    if (i >= 0 && j >= 0) {
      A[i][j] = sub(A[i][j], G);
      A[j][i] = sub(A[j][i], G);
    }
  }
  let x: Cx[];
  try {
    x = A.length ? solveCx(A, b) : [];
  } catch (e) {
    if (e instanceof SingularCxError)
      throw new GenError(
        'This circuit has no unique solution. Common causes: a loop made only of voltage sources / shorts / inductors (in DC), an op-amp without feedback, or dependent sources that contradict each other.',
      );
    throw e;
  }
  // the tiny links must carry (almost) no current; if one does, a current had nowhere else to go
  const vOf = (n: string) => (idx(n) >= 0 ? x[idx(n)] : ZERO);
  const scaleI = Math.max(1, ...[...net.branches, ...(o.extra ?? [])].filter((br) => br.type === 'I').map((br) => Math.abs(br.value)));
  if (links.some(([p, q]) => abs(sub(vOf(p), vOf(q))) * 1e-9 > 1e-12 * scaleI))
    throw new GenError('A current source (or an inductor current) has no closed path to flow through, for example in series with an open switch or a capacitor in DC. Check the wiring.');
  return results(net, o, sys, x);
}

function results(net: Network, o: GenOpts, sys: System, x: Cx[]): GenResult {
  const v: Record<string, Cx> = { [net.ref]: ZERO };
  sys.unknowns.forEach((u, k) => u.kind === 'v' && (v[u.node!] = x[k]));
  const auxVal = (owner: string, idx = 0): Cx => {
    const list = sys.unknowns.map((u, k) => [u, k] as const).filter(([u]) => u.kind === 'i' && u.owner === owner);
    return list[idx] ? x[list[idx][1]] : ZERO;
  };
  const omega = sys.omega;
  const res: GenResult = { v, vab: {}, i: {}, i2: {}, v2: {}, p: {}, diodes: { ...(o.diodes ?? {}) }, x, sys };
  const branches = [...net.branches, ...(o.extra ?? [])];
  const byId = new Map(branches.map((b) => [b.id, b]));
  const pf = o.mode === 'ac' ? (o.rms ? 1 : 0.5) : 1;
  const curr = (b: NetBranch, depth = 0): Cx => {
    if (depth > 8) return ZERO;
    const d = sub(v[b.n1], v[b.n2]);
    switch (b.type) {
      case 'R':
        return div(d, cx(b.value));
      case 'C':
        return o.mode === 'ac' ? mul(d, cx(0, omega * b.value)) : o.mode === 'state' ? auxVal(b.id) : ZERO;
      case 'L':
        return o.mode === 'ac' ? div(d, cx(0, omega * b.value)) : o.mode === 'state' ? cx(o.states?.[b.id] ?? 0) : auxVal(b.id);
      case 'I':
        return neg(sourceValue(b, o));
      case 'G':
      case 'F':
        return scale(ctrlValD(b, depth), -b.value);
      case 'OC':
        return ZERO;
      case 'SW':
        return switchClosed(b, o) ? auxVal(b.id) : ZERO;
      case 'D':
        return o.diodes?.[b.id] ? auxVal(b.id) : ZERO;
      case 'XF':
        return auxVal(b.id, 0);
      case 'OA':
        return ZERO;
      default:
        return auxVal(b.id);
    }
  };
  const ctrlValD = (b: NetBranch, depth: number): Cx => {
    const c = byId.get(b.el?.ctrl ?? '')!;
    return b.type === 'E' || b.type === 'G' ? sub(v[c.n1], v[c.n2]) : curr(c, depth + 1);
  };
  for (const b of branches) {
    const d = sub(v[b.n1], v[b.n2]);
    res.vab[b.id] = d;
    const i = curr(b);
    res.i[b.id] = i;
    if (b.type === 'XF') {
      res.v2[b.id] = sub(v[b.n3!], v[b.n4!]);
      res.i2[b.id] = auxVal(b.id, 1);
      res.p[b.id] = scale(add(mul(d, conj(i)), mul(res.v2[b.id], conj(res.i2[b.id]))), pf);
    } else if (b.type === 'OA') {
      const io = auxVal(b.id);
      res.v2[b.id] = v[b.n3!];
      res.i2[b.id] = io;
      res.p[b.id] = scale(neg(mul(v[b.n3!], conj(io))), pf);
    } else res.p[b.id] = scale(mul(d, conj(i)), pf);
  }
  return res;
}

/** Solve, finding the conducting/blocking state of every diode first. */
export function solveGeneral(net: Network, o: GenOpts): GenResult {
  const ds = [...net.branches, ...(o.extra ?? [])].filter((b) => b.type === 'D');
  if (!ds.length || o.diodes) return solveOnce(net, o);
  if (o.mode === 'ac') throw new GenError('Diodes are non-linear, so phasor (AC) analysis cannot include them. Use DC or remove the diode.');
  const eps = 1e-9;
  const ok = (r: GenResult, st: Record<string, boolean>) =>
    ds.every((d) => (st[d.id] ? r.i[d.id].re >= -eps : r.vab[d.id].re <= (d.value || 0) + eps));
  // 1) iterate: start with all ON, flip violators
  let st: Record<string, boolean> = Object.fromEntries(ds.map((d) => [d.id, true]));
  const seen = new Set<string>();
  for (let it = 0; it < 30; it++) {
    const sig = JSON.stringify(st);
    if (seen.has(sig)) break;
    seen.add(sig);
    let r: GenResult | null = null;
    try {
      r = solveOnce(net, { ...o, diodes: st });
    } catch {
      r = null;
    }
    if (r && ok(r, st)) return r;
    if (!r) break;
    const next = { ...st };
    for (const d of ds) {
      if (st[d.id] && r.i[d.id].re < -eps) next[d.id] = false;
      else if (!st[d.id] && r.vab[d.id].re > (d.value || 0) + eps) next[d.id] = true;
    }
    st = next;
  }
  // 2) brute force small counts
  if (ds.length <= 10) {
    for (let mask = 0; mask < 1 << ds.length; mask++) {
      const s2 = Object.fromEntries(ds.map((d, k) => [d.id, !!(mask & (1 << k))]));
      try {
        const r = solveOnce(net, { ...o, diodes: s2 });
        if (ok(r, s2)) return r;
      } catch {
        /* try next */
      }
    }
  }
  throw new GenError('Could not find consistent ON/OFF states for the diodes. Check the circuit (for example a diode directly across a voltage source).');
}

/* ---------------------------------------------------------------- textbook steps */

function texLinEq(l: Lin, unknowns: Unknown[]): string {
  const parts: string[] = [];
  [...l.c.entries()]
    .sort((a, b) => a[0] - b[0])
    .forEach(([i, c]) => {
      const t = tidy(c);
      if (abs(t) < 1e-12) return;
      if (t.im === 0) {
        const mag = Math.abs(t.re);
        const co = Math.abs(mag - 1) < 1e-12 ? '' : fmtNum(mag);
        parts.push(`${t.re < 0 ? '-' : '+'} ${co}${unknowns[i].tex}`);
      } else parts.push(`+ (${texRect(t)})${unknowns[i].tex}`);
    });
  let s = parts.join(' ').trim();
  if (s.startsWith('+ ')) s = s.slice(2);
  return `${s || '0'} = ${texRect(neg(l.k))}`;
}

export interface GenSteps {
  steps: Step[];
  res: GenResult;
}

/**
 * Explain a general solve as "modified nodal analysis": prepare the elements, list the unknowns,
 * KCL at each node, one extra equation per voltage-type element, then solve.
 */
export function generalNodalSteps(net: Network, o: GenOpts, opts: { intro?: string } = {}): GenSteps {
  const res = solveGeneral(net, o);
  const st = { ...o, diodes: res.diodes };
  const sys = buildSystem(net, st);
  const steps: Step[] = [];
  const names = net.names;
  const all = [...net.branches, ...(o.extra ?? [])];

  // 1. preparation
  const prepText: string[] = [];
  if (o.mode === 'ac') {
    prepText.push(`Work in the **phasor domain** at $\\omega = ${fmtNum(sys.omega)}\\,\\text{rad/s}$: every capacitor and inductor becomes an impedance and every source becomes a phasor (magnitude∠angle).`);
  }
  if (opts.intro) prepText.push(opts.intro);
  prepText.push(...sys.notes.map((n) => `- ${n}`));
  const srcs = all.filter((b) => b.type === 'V' || b.type === 'I');
  const srcLines = o.mode === 'ac' ? srcs.map((b) => `${b.type === 'V' ? 'V' : 'I'}_{${b.label}} = ${texPhasor(sourceValue(b, st))}\\,\\text{${b.type === 'V' ? 'V' : 'A'}}`) : [];
  const dState = all.filter((b) => b.type === 'D');
  if (dState.length)
    prepText.push(
      `Diodes are handled by **assume and check**: assume each diode is ON (a short${dState.some((d) => d.value) ? ' with its forward drop' : ''}) or OFF (open), solve, then check the assumption. The consistent choice is: ${dState.map((d) => `${d.label} **${res.diodes[d.id] ? 'ON' : 'OFF'}**`).join(', ')}.`,
    );
  if (prepText.length || sys.prep.length || srcLines.length)
    steps.push({ title: o.mode === 'ac' ? 'Convert to the phasor domain' : 'Prepare the circuit', text: prepText.join('\n'), math: [...sys.prep, ...srcLines], highlight: all.filter((b) => b.type === 'C' || b.type === 'L' || b.type === 'D' || b.type === 'SW').map((b) => b.id) });

  // 2. unknowns
  const vU = sys.unknowns.filter((u) => u.kind === 'v');
  const iU = sys.unknowns.filter((u) => u.kind === 'i');
  steps.push({
    title: 'Choose the unknowns',
    text:
      `Node **0** is the reference (0 V). Unknown node voltage${vU.length === 1 ? '' : 's'}: ${vU.map((u) => `$${u.tex}$`).join(', ') || 'none'}.` +
      (iU.length
        ? ` The current through a voltage source, short, op-amp output or transformer winding is not set by Ohm's law, so it is an extra unknown: ${iU.map((u) => `$${u.tex}$`).join(', ')}. (This is **modified nodal analysis**; it is the same as using supernodes, just written out in full.)`
        : ''),
    tip: 'KCL: the currents leaving a node add up to zero. Each extra current unknown comes with one extra equation from its element.',
  });

  // 3. controlling variables
  if (sys.ctrl.length)
    steps.push({
      title: 'Controlling variables of the dependent sources',
      text: 'Write each controlling voltage or current in terms of the unknowns. Dependent sources are never turned off: they always follow their controlling variable.',
      math: sys.ctrl.map((c) => c.def),
      highlight: all.filter((b) => b.type === 'E' || b.type === 'G' || b.type === 'H' || b.type === 'F').map((b) => b.id),
    });

  // 4. KCL
  const kclMath = sys.kcl.map((k) => {
    if (k.charge) return `\\text{Node ${names[k.node]} (charge):}\\quad ${k.charge.tex}`;
    let s = k.terms.map((t) => t.tex).join(' ').trim();
    if (s.startsWith('+ ')) s = s.slice(2);
    return `\\text{Node ${names[k.node]}:}\\quad ${s || '0'} = 0`;
  });
  const chargeRows = sys.kcl.filter((k) => k.charge);
  if (kclMath.length)
    steps.push({
      title: chargeRows.length ? 'KCL at each node (charge conservation where only capacitors connect)' : 'KCL at each node (currents leaving = 0)',
      text:
        (o.mode === 'ac' ? 'Same as DC nodal analysis, but with impedances (complex numbers) instead of resistances.' : 'Write one equation per unknown node voltage.') +
        (chargeRows.length
          ? ` For ${chargeRows.map((k) => `node ${names[k.node]}`).join(', ')} the only connections are capacitors, so we write **charge conservation** there: each capacitor holds $Q = C\\,V$, and the plates joined at the node started with no charge, so their charges add to zero.`
          : ''),
      math: kclMath,
      highlight: chargeRows.flatMap((k) => k.charge!.caps),
    });

  // 5. element equations
  if (sys.cons.length)
    steps.push({
      title: 'Extra equations from the elements',
      text: sys.cons.map((c) => `- ${c.why}`).join('\n'),
      math: sys.cons.map((c) => c.tex),
      highlight: sys.cons.map((c) => c.owner),
    });

  // 6. solve
  const rows: Lin[] = [...sys.kcl.map(kclRow), ...sys.cons.map((c) => c.lin)];
  const simpleReal = sys.real && rows.every((r) => [...r.c.values(), r.k].every((c) => Math.abs(c.im) < 1e-12));
  if (simpleReal && sys.unknowns.length) {
    const vars = sys.unknowns.map((_, i) => `x${i}`);
    const tex = Object.fromEntries(sys.unknowns.map((u, i) => [`x${i}`, u.tex]));
    const eqs: Eq[] = rows.map((r) => ({ coef: Object.fromEntries([...r.c.entries()].map(([i, c]) => [`x${i}`, c.re])), rhs: -r.k.re }));
    const simp = eqs.map((e) => simplifyForDisplay(e, vars, tex));
    steps.push({ title: 'Collect the terms', text: 'Move the known numbers to the right-hand side and group each unknown.', math: simp.flatMap((s) => s.lines) });
    try {
      const out = solveSystemSteps(simp.map((s) => s.eq), vars, tex, '');
      steps.push(...out.steps);
    } catch {
      steps.push({ title: 'Solve', math: sys.unknowns.map((u, i) => `${u.tex} = ${texRect(res.x[i])}`) });
    }
  } else if (sys.unknowns.length) {
    steps.push({ title: 'Collect the terms', text: 'Group each unknown (the coefficients are complex numbers).', math: rows.map((r) => texLinEq(r, sys.unknowns)) });
    steps.push({
      title: `Solve the ${sys.unknowns.length} equation${sys.unknowns.length > 1 ? 's' : ''}`,
      text: sys.unknowns.length > 1 ? "Solve them together (Cramer's rule or elimination work exactly as in DC, just with complex arithmetic; a calculator in complex mode helps)." : 'Divide by the coefficient.',
      math: sys.unknowns.map((u, i) => `${u.tex} = ${texPhasor(res.x[i])}${u.kind === 'v' ? '\\,\\text{V}' : '\\,\\text{A}'}`),
    });
  }
  if (dState.length)
    steps.push({
      title: 'Check the diode assumptions',
      kind: 'check',
      text: 'An ON diode must carry forward current (anode → cathode); an OFF diode must have no more than its turn-on voltage across it.',
      math: dState.map((d) =>
        res.diodes[d.id]
          ? `I_{${d.label}} = ${texEng(res.i[d.id].re, 'A')} \\ge 0 \\;\\checkmark`
          : `V_{${d.label}} = ${texEng(res.vab[d.id].re, 'V')} \\le ${fmtNum(d.value || 0)}\\,\\text{V} \\;\\checkmark`,
      ),
      highlight: dState.map((d) => d.id),
    });
  return { steps, res };
}

/** True for networks the classic resistor-only step engines can handle. */
export const isClassic = (net: Network) => net.branches.every((b) => b.type === 'R' || b.type === 'V' || b.type === 'I');

export const hasReactive = (net: Network) => net.branches.some((b) => b.type === 'C' || b.type === 'L' || (b.type === 'XF' && b.el?.xmode === 'coupled'));
export const hasDependent = (net: Network) => net.branches.some((b) => b.type === 'E' || b.type === 'G' || b.type === 'H' || b.type === 'F');

export { mul, div, add, sub, abs, conj, neg, cx, ZERO, ONE };
