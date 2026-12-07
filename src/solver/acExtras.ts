/**
 * Extra textbook results added automatically to AC (phasor) solutions:
 *  - resonance (series / parallel RLC formulas, or the general unity-power-factor frequency),
 *  - frequency response of the asked quantity (log-frequency plot, filter type, cut-off / bandwidth),
 *  - power factor and power factor correction for a single AC voltage source,
 *  - balanced three-phase (Y) source summary: line voltages, neutral current, total power.
 */
import type { NetBranch, Network } from '../model/netlist';
import type { AnalysisSettings, Target } from '../model/types';
import { fmtNum, texEng } from '../model/units';
import { abs, add, argDeg, div, neg, polar, sub, texPolar, texRect, ZERO, type Cx } from './complex';
import { solveGeneral, type GenOpts, type GenResult } from './general';
import type { Answer, Figure, Step } from './types';

const TWO_PI = 2 * Math.PI;
const indep = (b: NetBranch) => (b.type === 'V' || b.type === 'I') && !b.id.startsWith('__');

export interface AcExtrasIn {
  net: Network;
  full: GenResult;
  o: GenOpts;
  settings: AnalysisSettings;
  target: Target;
  /** node id of a node-voltage target */
  node?: string;
  nm: (n: string) => string;
}

/** Re-solve the circuit at another angular frequency (sources keep their phasors). */
function solverAt(net: Network, o: GenOpts) {
  const src = (b: NetBranch): Cx | undefined => (indep(b) ? polar(b.value, b.el?.phase ?? 0) : undefined);
  return (w: number): GenResult | null => {
    try {
      const r = solveGeneral(net, { ...o, omega: w, source: src });
      return r;
    } catch {
      return null;
    }
  };
}

/** Characteristic angular frequencies of the R, L, C combinations (for the sweep range). */
function characteristic(net: Network, omega: number): number[] {
  const R = net.branches.filter((b) => b.type === 'R' && b.value > 0).map((b) => b.value);
  const L = net.branches.filter((b) => b.type === 'L' && b.value > 0).map((b) => b.value);
  const C = net.branches.filter((b) => b.type === 'C' && b.value > 0).map((b) => b.value);
  const out = [omega];
  for (const l of L) for (const c of C) out.push(1 / Math.sqrt(l * c));
  for (const r of R) for (const c of C) out.push(1 / (r * c));
  for (const r of R) for (const l of L) out.push(r / l);
  return out.filter((w) => isFinite(w) && w > 0);
}

function sweepRange(net: Network, omega: number): [number, number] {
  const ch = characteristic(net, omega);
  let lo = Math.min(...ch) / 10, hi = Math.max(...ch) * 10;
  lo = Math.max(lo, omega / 1e4);
  hi = Math.min(hi, omega * 1e4);
  if (hi / lo < 100) {
    const g = Math.sqrt(lo * hi);
    lo = g / 10;
    hi = g * 10;
  }
  return [lo, hi];
}

const logspace = (lo: number, hi: number, n: number) => Array.from({ length: n }, (_, k) => lo * Math.pow(hi / lo, k / (n - 1)));

/** Bisection in log ω for f(ω) = 0 between a and b (f(a), f(b) of opposite sign). */
function bisect(f: (w: number) => number, a: number, b: number, it = 60): number {
  let fa = f(a);
  for (let k = 0; k < it; k++) {
    const m = Math.sqrt(a * b);
    const fm = f(m);
    if (!isFinite(fm)) break;
    if (Math.sign(fm) === Math.sign(fa)) {
      a = m;
      fa = fm;
    } else b = m;
  }
  return Math.sqrt(a * b);
}

/** Classify the network around a single source as a pure series loop or pure parallel set of R/L/C. */
function topology(net: Network, s: NetBranch): 'series' | 'parallel' | null {
  const passive = net.branches.filter((b) => b !== s);
  if (!passive.every((b) => b.type === 'R' || b.type === 'L' || b.type === 'C')) return null;
  const deg = new Map<string, number>();
  for (const b of net.branches) for (const n of [b.n1, b.n2]) deg.set(n, (deg.get(n) ?? 0) + 1);
  if ([...deg.values()].every((d) => d === 2) && net.branches.length === deg.size) return 'series';
  const key = (b: NetBranch) => [b.n1, b.n2].sort().join('|');
  if (net.branches.every((b) => key(b) === key(s))) return 'parallel';
  return null;
}

const unitW = (settings: AnalysisSettings) => (settings.freqUnit === 'Hz' ? 'Hz' : 'rad/s');
const toX = (w: number, settings: AnalysisSettings) => (settings.freqUnit === 'Hz' ? w / TWO_PI : w);
const fw = (w: number) => `\\omega = ${texEng(w, 'rad/s')}\\;(f = ${texEng(w / TWO_PI, 'Hz')})`;

export function acExtras({ net, full, o, settings, target, node, nm }: AcExtrasIn): { steps: Step[]; answers: Answer[] } {
  const steps: Step[] = [];
  const answers: Answer[] = [];
  const omega = o.omega ?? 0;
  if (!(omega > 0)) return { steps, answers };
  const sources = net.branches.filter(indep);
  if (net.branches.some((b) => b.type === 'D')) return { steps, answers };
  const at = solverAt(net, o);
  const single = sources.length === 1 ? sources[0] : null;
  const hasL = net.branches.some((b) => b.type === 'L');
  const hasC = net.branches.some((b) => b.type === 'C');
  const xu = unitW(settings);
  const resonances: number[] = [];

  // ------------------------------------------------------------ resonance
  if (single && hasL && hasC) {
    const topo = topology(net, single);
    const Rs = net.branches.filter((b) => b.type === 'R').map((b) => b.value);
    const Ls = net.branches.filter((b) => b.type === 'L').map((b) => b.value);
    const Cs = net.branches.filter((b) => b.type === 'C').map((b) => b.value);
    const sumv = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
    const par = (xs: number[]) => (xs.length ? 1 / sumv(xs.map((x) => 1 / x)) : Infinity);
    if (topo === 'series') {
      const R = sumv(Rs), L = sumv(Ls), C = par(Cs);
      const w0 = 1 / Math.sqrt(L * C);
      const Q = R > 0 ? (w0 * L) / R : Infinity;
      const bw = R / L;
      resonances.push(w0);
      const math = [
        ...(Rs.length > 1 || Ls.length > 1 || Cs.length > 1 ? [`R = ${texEng(R, 'Ω')},\\quad L = ${texEng(L, 'H')},\\quad C = ${texEng(C, 'F')}\\;\\text{(series totals)}`] : []),
        `\\omega_0 = \\frac{1}{\\sqrt{LC}} = \\frac{1}{\\sqrt{${fmtNum(L)} \\times ${fmtNum(C)}}} = ${texEng(w0, 'rad/s')}`,
        `f_0 = \\frac{\\omega_0}{2\\pi} = ${texEng(w0 / TWO_PI, 'Hz')}`,
        R > 0 ? `Q = \\frac{\\omega_0 L}{R} = \\frac{1}{R}\\sqrt{\\frac{L}{C}} = ${fmtNum(Q)}` : `Q \\to \\infty\\ \\text{(no resistance)}`,
        `BW = \\frac{R}{L} = ${texEng(bw, 'rad/s')}\\;(${texEng(bw / TWO_PI, 'Hz')}) = \\frac{\\omega_0}{Q}`,
      ];
      if (R > 0 && Q > 0.5) {
        const w1 = -bw / 2 + Math.sqrt((bw / 2) ** 2 + w0 * w0), w2 = bw / 2 + Math.sqrt((bw / 2) ** 2 + w0 * w0);
        math.push(`\\omega_{1,2} = \\sqrt{\\omega_0^2 + \\left(\\frac{R}{2L}\\right)^2} \\mp \\frac{R}{2L}`, `\\omega_1 = ${texEng(w1, 'rad/s')},\\quad \\omega_2 = ${texEng(w2, 'rad/s')}`);
      }
      if (single.type === 'V' && R > 0) {
        const V = single.value;
        math.push(`\\text{At } \\omega_0:\\; Z = R,\\quad |I|_{max} = \\frac{|V|}{R} = ${texEng(V / R, 'A')}`, `|V_L| = |V_C| = Q\\,|V| = ${texEng(Q * V, 'V')}`);
      }
      steps.push({
        title: 'Resonance (series RLC)',
        kind: 'info',
        text: `All parts are in **one loop**, so this is a series RLC circuit. At resonance $X_L = X_C$, the reactances cancel, the source sees only $R$ and the current is the largest. The working frequency is ${omega < w0 * 0.999 ? '**below** resonance, so the circuit is **capacitive** (current leads the voltage)' : omega > w0 * 1.001 ? '**above** resonance, so the circuit is **inductive** (current lags the voltage)' : '**at** resonance (unity power factor)'}.`,
        math,
        tip: 'Series resonance: impedance is minimum and current maximum. Q tells how sharp the peak is; BW = ω₀/Q.',
        highlight: net.branches.filter((b) => b.type !== 'V' && b.type !== 'I').map((b) => b.id),
      });
      answers.push({ label: 'f_0', value: w0 / TWO_PI, unit: 'Hz', note: `resonance, Q = ${fmtNum(Q)}` });
    } else if (topo === 'parallel') {
      const R = par(Rs), L = par(Ls), C = sumv(Cs);
      const w0 = 1 / Math.sqrt(L * C);
      const Q = isFinite(R) ? R * Math.sqrt(C / L) : Infinity;
      const bw = isFinite(R) ? 1 / (R * C) : 0;
      resonances.push(w0);
      steps.push({
        title: 'Resonance (parallel RLC)',
        kind: 'info',
        text: `All parts are connected **across the same two nodes**, so this is a parallel RLC circuit. At resonance the inductor and capacitor currents cancel, the circuit looks like $R$ alone and its impedance is the **largest**. ${single.type === 'V' ? 'Here a voltage source fixes the voltage, so the source current is the smallest at resonance.' : 'Driven by a current source, the voltage is the largest at resonance.'} The working frequency is ${omega < w0 * 0.999 ? '**below** resonance (the inductor dominates: inductive)' : omega > w0 * 1.001 ? '**above** resonance (the capacitor dominates: capacitive)' : '**at** resonance'}.`,
        math: [
          ...(Rs.length > 1 || Ls.length > 1 || Cs.length > 1 ? [`R = ${texEng(R, 'Ω')},\\quad L = ${texEng(L, 'H')},\\quad C = ${texEng(C, 'F')}\\;\\text{(parallel totals)}`] : []),
          `\\omega_0 = \\frac{1}{\\sqrt{LC}} = ${texEng(w0, 'rad/s')}`,
          `f_0 = \\frac{\\omega_0}{2\\pi} = ${texEng(w0 / TWO_PI, 'Hz')}`,
          isFinite(R) ? `Q = R\\sqrt{\\frac{C}{L}} = \\omega_0 R C = ${fmtNum(Q)}` : `Q \\to \\infty\\ \\text{(no resistor across the tank)}`,
          ...(isFinite(R) ? [`BW = \\frac{1}{RC} = ${texEng(bw, 'rad/s')}\\;(${texEng(bw / TWO_PI, 'Hz')})`] : []),
        ],
        tip: 'Parallel resonance: impedance is maximum. The same ω₀ = 1/√(LC), but Q = R·√(C/L) (the inverse of the series formula).',
        highlight: net.branches.filter((b) => b.type !== 'V' && b.type !== 'I').map((b) => b.id),
      });
      answers.push({ label: 'f_0', value: w0 / TWO_PI, unit: 'Hz', note: `resonance, Q = ${fmtNum(Q)}` });
    } else {
      // general: the source sees a purely resistive load. Scan Im(Z) and Im(Y) = 0
      // (Y catches an ideal anti-resonance where Z → ∞, Z catches a series short where Y → ∞).
      const [lo, hi] = sweepRange(net, omega);
      const ws = logspace(lo, hi, 240);
      const zy = (w: number): { z: Cx; y: Cx } | null => {
        const r = at(w);
        if (!r) return null;
        const v = neg(r.vab[single.id] ?? ZERO), i = r.i[single.id] ?? ZERO;
        if (!isFinite(abs(v)) || !isFinite(abs(i))) return null;
        return { z: abs(i) > 0 ? div(v, i) : { re: Infinity, im: 0 }, y: abs(v) > 0 ? div(i, v) : { re: Infinity, im: 0 } };
      };
      const vals = ws.map(zy);
      const found: { w: number; z: Cx | null }[] = [];
      for (const which of ['z', 'y'] as const) {
        const f = (w: number) => zy(w)?.[which].im ?? NaN;
        for (let k = 1; k < ws.length; k++) {
          const a = vals[k - 1]?.[which], b = vals[k]?.[which];
          if (!a || !b || !isFinite(a.im) || !isFinite(b.im) || a.im === 0 || Math.sign(a.im) === Math.sign(b.im)) continue;
          const w = bisect(f, ws[k - 1], ws[k]);
          const r = zy(w);
          const sc = Math.max(abs(a), abs(b));
          if (!r || !(Math.abs(r[which].im) < 1e-6 * sc)) continue;
          if (found.some((x) => Math.abs(x.w - w) < 1e-6 * w)) continue;
          found.push({ w, z: which === 'z' ? r.z : abs(r.y) < 1e-9 * sc ? null : div({ re: 1, im: 0 }, r.y) });
        }
      }
      found.sort((x, y) => x.w - y.w);
      const resZ = found.slice(0, 3);
      resonances.push(...resZ.map((x) => x.w));
      if (resonances.length) {
        steps.push({
          title: 'Resonance (unity power factor)',
          kind: 'info',
          text: `This is not a plain series or parallel RLC, so there is no one-line formula. Resonance is where the impedance seen by the source ${single.label} becomes **purely resistive** ($\\operatorname{Im} Z_{in} = 0$, power factor 1). Sweeping the frequency finds:`,
          math: resZ.map(({ w, z }) => `${fw(w)}:\\quad ${z ? `Z_{in} = ${texEng(z.re, 'Ω')}` : `Z_{in} \\to \\infty\\ \\text{(no current from the source)}`}`),
          tip: 'Every resonance makes the inductive and capacitive reactances cancel as seen from the source.',
        });
        answers.push({ label: 'f_0', value: resonances[0] / TWO_PI, unit: 'Hz', note: 'source sees a purely resistive load' });
      }
    }
  }

  // ------------------------------------------------------------ frequency response
  if (single && (hasL || hasC || net.branches.some((b) => b.type === 'XF' || b.type === 'OA'))) {
    const el = 'el' in target && target.el ? net.branches.find((b) => b.id === target.el) : undefined;
    type Q = { name: string; plain: string; unit: string; get: (r: GenResult) => number; mag: boolean };
    let q: Q | null = null;
    if (target.kind === 'current' && el) q = { name: `|I_{${el.label}}|`, plain: `|I(${el.label})|`, unit: 'A', get: (r) => abs(r.i[el.id] ?? ZERO), mag: true };
    else if (target.kind === 'voltage' && el) q = { name: `|V_{${el.label}}|`, plain: `|V(${el.label})|`, unit: 'V', get: (r) => abs(r.vab[el.id] ?? ZERO), mag: true };
    else if (target.kind === 'power' && el) q = { name: `P_{${el.label}}`, plain: `P(${el.label})`, unit: 'W', get: (r) => Math.abs((r.p[el.id] ?? ZERO).re), mag: false };
    else if (target.kind === 'nodeVoltage' && node) q = { name: `|V_{${nm(node)}}|`, plain: `|V(${nm(node)})|`, unit: 'V', get: (r) => abs(r.v[node] ?? ZERO), mag: true };
    if (q) {
      const [lo, hi] = sweepRange(net, omega);
      const ws = logspace(lo, hi, 161);
      const pts: { w: number; y: number }[] = [];
      for (const w of ws) {
        const r = at(w);
        const y = r ? q.get(r) : NaN;
        if (isFinite(y)) pts.push({ w, y });
      }
      if (pts.length > 20) {
        const ys = pts.map((p) => p.y);
        const peak = Math.max(...ys);
        const ip = ys.indexOf(peak);
        const first = ys[0], last = ys[ys.length - 1];
        const val = (w: number) => {
          const r = at(w);
          return r ? q!.get(r) : NaN;
        };
        const lines: string[] = [];
        let kind = '';
        const marks: { x: number; y: number; label: string }[] = [];
        const yHere = q.get(full);
        marks.push({ x: toX(omega, settings), y: yHere, label: 'here' });
        if (q.mag && peak > 0) {
          const lvl = peak / Math.SQRT2;
          const near = (a: number, b: number) => Math.abs(a - b) <= 0.02 * Math.max(a, b);
          const fmtW = (w: number) => `${texEng(w, 'rad/s')}\\;(${texEng(w / TWO_PI, 'Hz')})`;
          if (near(first, peak) && last < lvl) {
            const ref = Math.max(peak, val(pts[0].w / 1e4) || 0);
            const k = ys.findIndex((y) => y < ref / Math.SQRT2);
            const wc = bisect((w) => val(w) - ref / Math.SQRT2, pts[k - 1].w, pts[k].w);
            kind = 'a **low-pass** response: low frequencies pass, high frequencies are cut';
            lines.push(`\\text{cut-off } (-3\\,\\text{dB}, \\; ${q.name} = ${q.name}_{max}/\\sqrt2):\\quad \\omega_c = ${fmtW(wc)}`);
            marks.push({ x: toX(wc, settings), y: val(wc), label: '−3 dB' });
          } else if (near(last, peak) && first < lvl) {
            const ref = Math.max(peak, val(pts[pts.length - 1].w * 1e4) || 0);
            let k = ys.length - 1;
            while (k > 0 && ys[k - 1] >= ref / Math.SQRT2) k--;
            const wc = bisect((w) => val(w) - ref / Math.SQRT2, pts[k - 1].w, pts[k].w);
            kind = 'a **high-pass** response: high frequencies pass, low frequencies are cut';
            lines.push(`\\text{cut-off } (-3\\,\\text{dB}):\\quad \\omega_c = ${fmtW(wc)}`);
            marks.push({ x: toX(wc, settings), y: val(wc), label: '−3 dB' });
          } else if (ip > 0 && ip < ys.length - 1 && first < lvl && last < lvl) {
            // refine the peak (ternary search in log ω), then use its exact −3 dB level
            let ta = pts[ip - 1].w, tb = pts[ip + 1].w;
            for (let it = 0; it < 80; it++) {
              const m1 = ta * Math.pow(tb / ta, 1 / 3), m2 = ta * Math.pow(tb / ta, 2 / 3);
              if (val(m1) < val(m2)) ta = m1;
              else tb = m2;
            }
            const pk = Math.max(peak, val(Math.sqrt(ta * tb)));
            const lv = pk / Math.SQRT2;
            const cross = (a: number, b: number) => bisect((w) => val(w) - lv, a, b);
            let a = ip;
            while (a > 0 && ys[a - 1] >= lv) a--;
            let b = ip;
            while (b < ys.length - 1 && ys[b + 1] >= lv) b++;
            const w1 = cross(pts[a - 1].w, pts[a].w), w2 = cross(pts[b].w, pts[b + 1].w);
            const wp = resonances.find((w) => w > w1 && w < w2) ?? Math.sqrt(ta * tb);
            kind = 'a **band-pass** response: only frequencies near the peak pass';
            lines.push(`\\omega_1 = ${fmtW(w1)}`, `\\omega_2 = ${fmtW(w2)}`);
            lines.push(`BW = \\omega_2 - \\omega_1 = ${texEng(w2 - w1, 'rad/s')}\\;(${texEng((w2 - w1) / TWO_PI, 'Hz')})`, `Q = \\frac{\\omega_0}{BW} = ${fmtNum(wp / (w2 - w1))}`);
            const sym = settings.freqUnit === 'Hz' ? 'f' : 'ω';
            marks.push({ x: toX(w1, settings), y: val(w1), label: `${sym}₁` }, { x: toX(w2, settings), y: val(w2), label: `${sym}₂` });
          } else {
            const mn = Math.min(...ys);
            const im = ys.indexOf(mn);
            if (im > 0 && im < ys.length - 1 && mn < Math.min(first, last) / Math.SQRT2) {
              kind = 'a **band-stop (notch)** response: frequencies near the dip are blocked';
              lines.push(`\\text{notch at } \\omega \\approx ${fmtW(pts[im].w)}`);
              marks.push({ x: toX(pts[im].w, settings), y: mn, label: 'notch' });
            }
          }
        }
        for (const w0 of resonances) if (!marks.some((m) => Math.abs(m.x - toX(w0, settings)) < 1e-6 * m.x)) marks.push({ x: toX(w0, settings), y: val(w0), label: 'f₀' });
        const fig: Figure = {
          type: 'plot',
          title: `${q.plain} against frequency`,
          xLabel: settings.freqUnit === 'Hz' ? 'f' : 'ω',
          yLabel: q.plain,
          xUnit: xu,
          yUnit: q.unit,
          logX: true,
          series: [{ name: q.name, xs: pts.map((p) => toX(p.w, settings)), ys: pts.map((p) => p.y) }],
          marks: marks.filter((m) => isFinite(m.y)),
        };
        steps.push({
          title: 'Frequency response',
          kind: 'info',
          text: `The same circuit solved again at many frequencies (log scale), with the source amplitude fixed.${kind ? ` It shows ${kind}.` : ''} The dot marked "here" is the working frequency.`,
          math: lines.length ? lines : undefined,
          figure: fig,
          tip: q.mag ? 'The −3 dB (half-power) points are where the amplitude falls to 1/√2 ≈ 0.707 of its maximum.' : undefined,
        });
      }
    }
  }

  // ------------------------------------------------------------ power factor and its correction
  const vsrc = sources.filter((b) => b.type === 'V');
  const elP = 'el' in target && target.el ? target.el : undefined;
  if (single && single.type === 'V' && (target.kind === 'all' || (target.kind === 'power' && elP === single.id))) {
    const S = neg(full.p[single.id] ?? ZERO); // delivered by the source
    const P = S.re, Qv = S.im, Sm = abs(S);
    if (P > 1e-12 * Math.max(1, Sm)) {
      const pf = P / Sm;
      const lag = Qv > 1e-9 * Sm, lead = Qv < -1e-9 * Sm;
      const Vrms = settings.rms ? single.value : single.value / Math.SQRT2;
      const math = [
        `S = P + jQ = ${texRect(S)}\\;\\text{VA}`,
        `|S| = \\sqrt{P^2 + Q^2} = ${texEng(Sm, 'VA')}`,
        `\\text{pf} = \\cos\\theta = \\frac{P}{|S|} = \\frac{${fmtNum(P)}}{${fmtNum(Sm)}} = ${fmtNum(pf)}`,
        lag ? '\\text{lagging: } Q > 0 \\text{ (inductive load)}' : lead ? '\\text{leading: } Q < 0 \\text{ (capacitive load)}' : '\\text{unity power factor}',
      ];
      const sub: Step[] = [];
      if ((lag || lead) && pf < 0.95) {
        for (const target of [1, 0.95]) {
          const Qnew = (lag ? 1 : -1) * P * Math.tan(Math.acos(target));
          const Qc = Qv - Qnew; // reactive power the new part must take away (VAR)
          const Inow = Sm / Vrms, Inew = P / (target * Vrms);
          if (lag) {
            const C = Qc / (omega * Vrms * Vrms);
            sub.push({
              title: `Correct to pf = ${target}`,
              math: [
                `Q_{new} = P\\tan(\\cos^{-1} ${target}) = ${texEng(Qnew, 'VAR')}`,
                `Q_C = Q - Q_{new} = ${fmtNum(Qv)} - ${fmtNum(Qnew)} = ${texEng(Qc, 'VAR')}`,
                `C = \\frac{Q_C}{\\omega V_{rms}^2} = \\frac{${fmtNum(Qc)}}{${fmtNum(omega)} \\times ${fmtNum(Vrms)}^2} = ${texEng(C, 'F')}`,
                `|I_{source}|_{rms}: ${texEng(Inow, 'A')} \\to ${texEng(Inew, 'A')}`,
              ],
            });
            if (target === 1) answers.push({ label: 'C_{pf=1}', value: C, unit: 'F', note: `across ${single.label} for unity power factor` });
          } else {
            const L = (Vrms * Vrms) / (omega * -Qc);
            sub.push({
              title: `Correct to pf = ${target}`,
              math: [
                `Q_{new} = ${texEng(Qnew, 'VAR')},\\quad Q_L = Q_{new} - Q = ${texEng(-Qc, 'VAR')}`,
                `L = \\frac{V_{rms}^2}{\\omega Q_L} = \\frac{${fmtNum(Vrms)}^2}{${fmtNum(omega)} \\times ${fmtNum(-Qc)}} = ${texEng(L, 'H')}`,
                `|I_{source}|_{rms}: ${texEng(Inow, 'A')} \\to ${texEng(Inew, 'A')}`,
              ],
            });
            if (target === 1) answers.push({ label: 'L_{pf=1}', value: L, unit: 'H', note: `across ${single.label} for unity power factor` });
          }
        }
      }
      steps.push({
        title: sub.length ? 'Power factor and its correction' : 'Power factor',
        kind: 'info',
        text: sub.length
          ? `The load takes reactive power, so the source must supply more current than the real power needs. Putting ${lag ? 'a **capacitor**' : 'an **inductor**'} directly across ${single.label} supplies that reactive power locally: $P$ stays the same, $Q$ and the line current drop. $V_{rms} = ${fmtNum(Vrms)}$ V${settings.rms ? '' : ' (peak ÷ √2)'}.`
          : `Complex power delivered by ${single.label}.`,
        math,
        sub: sub.length ? sub : undefined,
        tip: sub.length ? 'pf correction only changes what the source supplies; the voltage and power of the load itself do not change.' : undefined,
      });
      answers.push({ label: '\\text{pf}', value: pf, unit: '', text: String(Number(pf.toPrecision(4))), note: lag ? 'lagging' : lead ? 'leading' : 'unity' });
    }
  }

  // ------------------------------------------------------------ balanced three-phase (Y) sources
  if (vsrc.length === 3 && sources.length === 3) {
    const common = vsrc[0].n2;
    const mags = vsrc.map((b) => b.value);
    const ph = vsrc.map((b) => b.el?.phase ?? 0);
    const norm = (d: number) => ((((d % 360) + 540) % 360) - 180);
    const diffs = [norm(ph[0] - ph[1]), norm(ph[1] - ph[2]), norm(ph[2] - ph[0])].map((d) => Math.abs(d));
    if (vsrc.every((b) => b.n2 === common) && mags.every((m) => Math.abs(m - mags[0]) < 1e-9 * Math.max(1, mags[0])) && diffs.every((d) => Math.abs(d - 120) < 1e-6)) {
      // order a, b, c: b lags a by 120°
      const order = [...vsrc].sort((x, y) => (x.el?.phase ?? 0) - (y.el?.phase ?? 0)).reverse();
      let a = order[0];
      for (const s of vsrc) if (Math.abs(norm((s.el?.phase ?? 0) - 0)) < Math.abs(norm((a.el?.phase ?? 0) - 0))) a = s;
      const lagOf = (s: NetBranch) => vsrc.find((t) => Math.abs(norm((s.el?.phase ?? 0) - (t.el?.phase ?? 0) - 120)) < 1e-6)!;
      const b = lagOf(a), c = lagOf(b);
      const V = (s: NetBranch) => sub(full.v[s.n1] ?? ZERO, full.v[common] ?? ZERO);
      const I = (s: NetBranch) => neg(full.i[s.id] ?? ZERO); // leaving the + terminal
      const Vab = sub(full.v[a.n1] ?? ZERO, full.v[b.n1] ?? ZERO);
      const Vbc = sub(full.v[b.n1] ?? ZERO, full.v[c.n1] ?? ZERO);
      const Vca = sub(full.v[c.n1] ?? ZERO, full.v[a.n1] ?? ZERO);
      const In = add(add(I(a), I(b)), I(c));
      const Stot = [a, b, c].map((s) => neg(full.p[s.id] ?? ZERO)).reduce(add, ZERO);
      const Im = [a, b, c].map((s) => abs(I(s)));
      const balanced = Math.max(...Im) - Math.min(...Im) < 1e-6 * Math.max(1e-12, ...Im) && abs(In) < 1e-6 * Math.max(1e-12, Im[0]);
      const Vp = mags[0], Vl = abs(Vab);
      const k = settings.rms ? 1 : 0.5; // peak phasors: P = ½·√3·V_L·I_L·cosθ
      const math = [
        `V_{${a.label}} = ${texPolar(V(a))},\\; V_{${b.label}} = ${texPolar(V(b))},\\; V_{${c.label}} = ${texPolar(V(c))}`,
        `V_{ab} = V_{${a.label}} - V_{${b.label}} = ${texPolar(Vab)}\\;\\text{V}`,
        `|V_L| = \\sqrt3\\,V_p = \\sqrt3 \\times ${fmtNum(Vp)} = ${fmtNum(Vl)}\\;\\text{V}\\quad(\\text{leads by } 30^\\circ)`,
        `V_{bc} = ${texPolar(Vbc)},\\quad V_{ca} = ${texPolar(Vca)}\\;\\text{V}`,
        `I_a = ${texPolar(I(a))}\\;\\text{A}`,
        `I_b = ${texPolar(I(b))},\\quad I_c = ${texPolar(I(c))}\\;\\text{A}`,
        `I_n = I_a + I_b + I_c = ${texRect(In)}\\;\\text{A}`,
        `S_{3\\phi} = ${texRect(Stot)}\\;\\text{VA}`,
      ];
      if (balanced && Im[0] > 0) {
        const th = argDeg(V(a)) - argDeg(I(a));
        math.push(`P_{3\\phi} = ${settings.rms ? '' : '\\tfrac12\\cdot'}\\sqrt3\\, V_L I_L \\cos\\theta`, `= ${settings.rms ? '' : '\\tfrac12\\times'}\\sqrt3 \\times ${fmtNum(Vl)} \\times ${fmtNum(Im[0])} \\times \\cos(${fmtNum(th)}^\\circ) = ${texEng(k * Math.sqrt(3) * Vl * Im[0] * Math.cos((th * Math.PI) / 180), 'W')}`);
      }
      steps.push({
        title: balanced ? 'Balanced three-phase (Y) summary' : 'Three-phase (Y) summary',
        kind: 'info',
        text: `${a.label}, ${b.label}, ${c.label} have equal size and are 120° apart with a common neutral, so they form a three-phase Y source (sequence ${a.label} → ${b.label} → ${c.label}). ${balanced ? 'The loads are **balanced**: the line currents are equal in size, 120° apart, and the neutral carries **no current**, so each phase can be solved on its own (per-phase equivalent).' : 'The loads are **unbalanced**, so the line currents differ and the neutral carries the difference.'}`,
        math,
        tip: 'Y connection: V_line = √3·V_phase (leading by 30°), I_line = I_phase. Δ connection: V_line = V_phase, I_line = √3·I_phase.',
      });
      answers.push({ label: 'V_L', value: Vl, unit: 'V', note: 'line-to-line voltage' }, { label: 'P_{3\\phi}', value: Stot.re, unit: 'W', note: 'total real power' });
    }
  }

  return { steps, answers: target.kind === 'all' ? answers : answers.filter((a) => a.label.includes('pf')) };
}
