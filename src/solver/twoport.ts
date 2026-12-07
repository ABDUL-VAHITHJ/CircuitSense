/** Two-port network parameters (Z, Y, h, g, ABCD) by test sources, with conversions. */
import type { NetBranch, Netlist } from '../model/netlist';
import type { AnalysisSettings } from '../model/types';
import { omegaOf } from '../model/types';
import { fmtNum } from '../model/units';
import { abs, cx, div, fmtRect, mul, neg, sub, texRect, ZERO, type Cx } from './complex';
import { GenError, generalNodalSteps, hasReactive, solveGeneral, type GenOpts } from './general';
import type { Answer, Solution, Step } from './types';

type M2 = [[Cx, Cx], [Cx, Cx]];
const det = (m: M2) => sub(mul(m[0][0], m[1][1]), mul(m[0][1], m[1][0]));
const ok = (z: Cx) => isFinite(z.re) && isFinite(z.im);
const okM = (m: M2 | null): m is M2 => !!m && m.flat().every(ok);
const tm = (m: M2 | null) => (okM(m) ? `\\begin{bmatrix} ${texRect(m[0][0])} & ${texRect(m[0][1])} \\\\ ${texRect(m[1][0])} & ${texRect(m[1][1])} \\end{bmatrix}` : '\\text{does not exist}');
const small = (z: Cx, ref = 1) => abs(z) < 1e-9 * Math.max(1, ref);

function inv2(m: M2): M2 | null {
  const d = det(m);
  if (small(d, abs(m[0][0]) * abs(m[1][1]) + abs(m[0][1]) * abs(m[1][0]))) return null;
  return [
    [div(m[1][1], d), neg(div(m[0][1], d))],
    [neg(div(m[1][0], d)), div(m[0][0], d)],
  ];
}

export function analyzeTwoPort(netlist: Netlist, settings: AnalysisSettings, nodeOf: (k?: string) => string | undefined): { solution?: Solution; error?: string } {
  const net = netlist.network;
  const port = settings.port ?? {};
  const p1 = nodeOf(port.p1), q1 = nodeOf(port.q1), p2 = nodeOf(port.p2), q2 = nodeOf(port.q2);
  if (!p1 || !q1 || !p2 || !q2) return { error: 'Choose the + and − nodes of port 1 and port 2 in "What to find".' };
  if (p1 === q1 || p2 === q2) return { error: 'Each port needs two different nodes.' };
  if (net.branches.some((b) => b.type === 'D')) return { error: 'Two-port parameters need a linear circuit, and diodes are not linear.' };
  const reactive = hasReactive(net) || net.branches.some((b) => b.type === 'XF');
  const omega = omegaOf(settings);
  const o: GenOpts = reactive ? { mode: 'ac', omega } : { mode: 'dc' };
  const off: GenOpts['source'] = (b) => ((b.type === 'V' || b.type === 'I') && !b.id.startsWith('__') ? ZERO : undefined);
  const nm = (n: string) => (n === net.ref ? '0' : net.names[n]);
  const steps: Step[] = [];
  const warnings: string[] = netlist.issues.filter((i) => i.level === 'warning').map((i) => i.text);
  if (net.branches.some((b) => (b.type === 'V' || b.type === 'I') && b.value !== 0)) warnings.push('Independent sources inside the two-port are turned off (parameters describe the passive/dependent network only).');

  steps.push({
    title: 'Set up the ports',
    text:
      `Port 1: + at node **${nm(p1)}**, − at node **${nm(q1)}**. Port 2: + at node **${nm(p2)}**, − at node **${nm(q2)}**. Port currents $I_1, I_2$ flow **into** the + terminals.` +
      (reactive ? `\nThe network has reactive parts, so the parameters are impedances at $\\omega = ${fmtNum(omega)}\\,\\text{rad/s}$.` : '') +
      '\nWe apply test sources at the ports (independent sources inside are off) and measure the responses.',
    tip: 'z₁₁ = V₁/I₁ with port 2 open (I₂ = 0); y₁₁ = I₁/V₁ with port 2 shorted (V₂ = 0), and so on.',
  });

  const t = (id: string, type: 'I' | 'V', n1: string, n2: string, value: number): NetBranch => ({ id, label: id.replace('__', ''), type, value, n1, n2 });
  // ---- Z: inject currents
  let Zm: M2 | null = null;
  const zSteps: Step[] = [];
  try {
    const cols: Cx[][] = [];
    for (const k of [1, 2]) {
      const [p, q] = k === 1 ? [p1, q1] : [p2, q2];
      const out = generalNodalSteps(net, { ...o, source: off, extra: [t(`__I${k}`, 'I', p, q, 1)] }, { intro: `Inject $I_${k} = 1\\,\\text{A}$ into port ${k}; the other port is open.` });
      const v1 = sub(out.res.v[p1], out.res.v[q1]), v2 = sub(out.res.v[p2], out.res.v[q2]);
      cols.push([v1, v2]);
      zSteps.push({ title: `$I_${k} = 1\\,\\text{A}$, port ${k === 1 ? 2 : 1} open`, sub: out.steps, math: [`z_{1${k}} = \\frac{V_1}{I_${k}} = ${texRect(v1)}\\,\\Omega,\\qquad z_{2${k}} = \\frac{V_2}{I_${k}} = ${texRect(v2)}\\,\\Omega`] });
    }
    Zm = [
      [cols[0][0], cols[1][0]],
      [cols[0][1], cols[1][1]],
    ];
  } catch (e) {
    if (!(e instanceof GenError)) throw e;
    Zm = null;
  }
  // ---- Y: apply voltages
  let Ym: M2 | null = null;
  const ySteps: Step[] = [];
  try {
    const cols: Cx[][] = [];
    for (const k of [1, 2]) {
      const v1 = t('__V1', 'V', p1, q1, k === 1 ? 1 : 0), v2 = t('__V2', 'V', p2, q2, k === 2 ? 1 : 0);
      const r = solveGeneral(net, { ...o, source: off, extra: [v1, v2] });
      // aux current of a V source flows a→b through it, i.e. out of the network at the + terminal
      const i1 = neg(r.i['__V1']), i2 = neg(r.i['__V2']);
      cols.push([i1, i2]);
      ySteps.push({ title: `$V_${k} = 1\\,\\text{V}$, port ${k === 1 ? 2 : 1} shorted`, math: [`y_{1${k}} = \\frac{I_1}{V_${k}} = ${texRect(i1)}\\,\\text{S},\\qquad y_{2${k}} = \\frac{I_2}{V_${k}} = ${texRect(i2)}\\,\\text{S}`] });
    }
    Ym = [
      [cols[0][0], cols[1][0]],
      [cols[0][1], cols[1][1]],
    ];
  } catch (e) {
    if (!(e instanceof GenError)) throw e;
    Ym = null;
  }
  if (!Zm && !Ym) return { error: 'Neither the Z nor the Y parameters exist for these ports. Check that both ports are connected to the network.' };
  if (!Zm && Ym) Zm = inv2(Ym);
  if (!Ym && Zm) Ym = inv2(Zm);
  if (Zm && Ym && !okM(Zm)) Zm = inv2(Ym);

  steps.push({
    title: 'Z parameters (open-circuit impedances)',
    text: '$V_1 = z_{11}I_1 + z_{12}I_2$, $V_2 = z_{21}I_1 + z_{22}I_2$. Inject 1 A into one port with the other open and measure both port voltages.',
    sub: zSteps.length ? zSteps : undefined,
    math: [`[Z] = ${tm(Zm)}\\,\\Omega`],
  });
  steps.push({
    title: 'Y parameters (short-circuit admittances)',
    text: '$I_1 = y_{11}V_1 + y_{12}V_2$, $I_2 = y_{21}V_1 + y_{22}V_2$. Apply 1 V to one port with the other shorted and measure both port currents. (Also $[Y] = [Z]^{-1}$.)',
    sub: ySteps.length ? ySteps : undefined,
    math: [`[Y] = ${tm(Ym)}\\,\\text{S}`],
  });

  // ---- conversions
  let H: M2 | null = null, Gm: M2 | null = null, T: M2 | null = null;
  if (okM(Zm) && !small(Zm[1][1])) {
    const dz = det(Zm);
    H = [
      [div(dz, Zm[1][1]), div(Zm[0][1], Zm[1][1])],
      [neg(div(Zm[1][0], Zm[1][1])), div(cx(1), Zm[1][1])],
    ];
  } else if (okM(Ym) && !small(Ym[0][0])) {
    const dy = det(Ym);
    H = [
      [div(cx(1), Ym[0][0]), neg(div(Ym[0][1], Ym[0][0]))],
      [div(Ym[1][0], Ym[0][0]), div(dy, Ym[0][0])],
    ];
  }
  if (okM(H)) Gm = inv2(H);
  if (okM(Zm) && !small(Zm[1][0])) {
    const dz = det(Zm);
    T = [
      [div(Zm[0][0], Zm[1][0]), div(dz, Zm[1][0])],
      [div(cx(1), Zm[1][0]), div(Zm[1][1], Zm[1][0])],
    ];
  } else if (okM(Ym) && !small(Ym[1][0])) {
    const dy = det(Ym);
    T = [
      [neg(div(Ym[1][1], Ym[1][0])), neg(div(cx(1), Ym[1][0]))],
      [neg(div(dy, Ym[1][0])), neg(div(Ym[0][0], Ym[1][0]))],
    ];
  }
  steps.push({
    title: 'Hybrid (h) and inverse hybrid (g) parameters',
    text: '$V_1 = h_{11}I_1 + h_{12}V_2$, $I_2 = h_{21}I_1 + h_{22}V_2$ (used for transistor models). From Z: $h_{11} = \\Delta_z/z_{22}$, $h_{12} = z_{12}/z_{22}$, $h_{21} = -z_{21}/z_{22}$, $h_{22} = 1/z_{22}$. $[g] = [h]^{-1}$.',
    math: [`[h] = ${tm(H)}`, `[g] = ${tm(Gm)}`],
  });
  steps.push({
    title: 'Transmission (ABCD) parameters',
    text: '$V_1 = AV_2 - BI_2$, $I_1 = CV_2 - DI_2$ (handy for cascades: multiply the matrices). From Z: $A = z_{11}/z_{21}$, $B = \\Delta_z/z_{21}$, $C = 1/z_{21}$, $D = z_{22}/z_{21}$.',
    math: [`\\begin{bmatrix} A & B \\\\ C & D \\end{bmatrix} = ${tm(T)}`],
  });

  // ---- properties
  const props: string[] = [];
  const ref = okM(Zm) ? Zm : Ym;
  if (okM(ref)) {
    const scaleRef = abs(ref[0][0]) + abs(ref[1][1]) + abs(ref[0][1]);
    const recip = small(sub(ref[0][1], ref[1][0]), scaleRef);
    const sym = recip && small(sub(ref[0][0], ref[1][1]), scaleRef);
    props.push(`\\text{Reciprocal } (${okM(Zm) ? 'z_{12} = z_{21}' : 'y_{12} = y_{21}'}): \\ ${recip ? '\\text{yes}' : '\\text{no}'}`);
    props.push(`\\text{Symmetrical } (${okM(Zm) ? 'z_{11} = z_{22}' : 'y_{11} = y_{22}'}\\text{ and reciprocal}): \\ ${sym ? '\\text{yes}' : '\\text{no}'}`);
    if (okM(T)) props.push(`AD - BC = ${texRect(det(T))}\\ ${recip ? '(= 1 \\text{ for a reciprocal network})' : ''}`);
  }
  steps.push({ title: 'Properties', kind: 'check', text: 'Networks of R, L, C and transformers are always reciprocal; dependent sources usually break reciprocity.', math: props });

  const ans = (name: string, m: M2 | null, unit: string[]): Answer[] =>
    okM(m)
      ? [
          { label: `${name}_{11}`, value: abs(m[0][0]), unit: unit[0], text: `${fmtRect(m[0][0])} ${unit[0]}` },
          { label: `${name}_{12}`, value: abs(m[0][1]), unit: unit[1], text: `${fmtRect(m[0][1])} ${unit[1]}` },
          { label: `${name}_{21}`, value: abs(m[1][0]), unit: unit[2], text: `${fmtRect(m[1][0])} ${unit[2]}` },
          { label: `${name}_{22}`, value: abs(m[1][1]), unit: unit[3], text: `${fmtRect(m[1][1])} ${unit[3]}` },
        ]
      : [];
  const answers: Answer[] = [
    ...ans('z', Zm, ['Ω', 'Ω', 'Ω', 'Ω']),
    ...ans('y', Ym, ['S', 'S', 'S', 'S']),
    ...ans('h', H, ['Ω', '', '', 'S']),
    ...(okM(T)
      ? [
          { label: 'A', value: abs(T[0][0]), unit: '', text: fmtRect(T[0][0]) },
          { label: 'B', value: abs(T[0][1]), unit: 'Ω', text: `${fmtRect(T[0][1])} Ω` },
          { label: 'C', value: abs(T[1][0]), unit: 'S', text: `${fmtRect(T[1][0])} S` },
          { label: 'D', value: abs(T[1][1]), unit: '', text: fmtRect(T[1][1]) },
        ]
      : []),
  ];
  return {
    solution: {
      method: 'auto',
      methodName: 'Two-port network parameters',
      why: 'Each parameter set is found by a pair of simple tests (open or short one port, drive the other). The others follow by standard conversions.',
      steps,
      answers,
      table: [],
      nodeVoltages: [],
      warnings,
      domainLabel: reactive ? `Two-port · ω = ${fmtNum(omega)} rad/s` : 'Two-port · DC (resistive)',
    },
  };
}
