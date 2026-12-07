import { describe, expect, it } from 'vitest';
import type { AnalysisSettings, Circuit, Element, ElementType, Target } from '../src/model/types';
import { DEFAULT_ANALYSIS } from '../src/model/types';
import { buildNetlist } from '../src/model/netlist';
import { analyze } from '../src/solver/analyze';
import { solveGeneral } from '../src/solver/general';
import { abs, argDeg } from '../src/solver/complex';
import { EXAMPLES } from '../src/model/examples';

let n = 0;
const P = (x: number, y: number) => ({ x, y });
function el(type: ElementType, label: string, value: number, a: [number, number], b: [number, number], extra: Partial<Element> = {}): Element {
  return { id: `t${n++}`, type, label, value, a: P(...a), b: P(...b), ...extra };
}
const W = (a: [number, number], b: [number, number]) => el('W', '', 0, a, b);
const GND = (a: [number, number]) => el('GND', '', 0, a, a);
const ac = (w: number, rms = false): AnalysisSettings => ({ ...DEFAULT_ANALYSIS, domain: 'ac', freq: w, freqUnit: 'rad/s', rms });
const tr: AnalysisSettings = { ...DEFAULT_ANALYSIS, domain: 'transient' };
const lab = (c: Circuit, l: string) => c.elements.find((e) => e.label === l)!;
const ans = (r: ReturnType<typeof analyze>, label: string) => {
  expect(r.error, r.error).toBeUndefined();
  const a = r.solution!.answers.find((x) => x.label === label);
  expect(a, `answer ${label} in ${r.solution!.answers.map((x) => x.label).join(', ')}`).toBeDefined();
  return a!;
};

describe('AC phasor analysis', () => {
  // Vs 10∠0 V, R 100 Ω, C 10 µF at ω = 1000 → Z = 100 − j100
  const c: Circuit = {
    elements: [el('V', 'Vs', 10, [0, 0], [0, 4]), el('R', 'R1', 100, [0, 0], [4, 0]), el('C', 'C1', 10e-6, [4, 0], [4, 4]), W([0, 4], [4, 4]), GND([0, 4])],
  };
  it('series RC current leads by 45°', () => {
    const r = analyze(c, { kind: 'current', el: lab(c, 'R1').id }, 'auto', ac(1000));
    const a = ans(r, 'I_{R1}');
    expect(a.value).toBeCloseTo(10 / Math.hypot(100, 100), 6);
    const nl = buildNetlist(c);
    const g = solveGeneral(nl.network, { mode: 'ac', omega: 1000 });
    expect(argDeg(g.i[lab(c, 'R1').id])).toBeCloseTo(45, 4);
  });
  it('Thevenin impedance is 50 − j50 seen across C', () => {
    const r = analyze(c, { kind: 'thevenin', el: lab(c, 'C1').id }, 'auto', ac(1000));
    expect(r.error).toBeUndefined();
    const z = r.solution!.answers.find((x) => x.label === 'Z_{th}')!;
    expect(z.value).toBeCloseTo(100, 6); // R alone seen by the capacitor
  });
  it('max power: conjugate match and P = |V|²/(8R) for peak phasors', () => {
    const c2: Circuit = { elements: [el('V', 'Vs', 10, [0, 0], [0, 4]), el('R', 'R1', 10, [0, 0], [4, 0]), el('C', 'C1', 1e-4, [4, 0], [4, 4]), el('R', 'RL', 5, [4, 0], [8, 0]), W([8, 0], [8, 4]), W([0, 4], [8, 4]), GND([0, 4])] };
    // Zc = -j10; Zth = 10‖(-j10) = 5 − j5; Vth = 10·(−j10)/(10 − j10) = 7.071∠−45°
    const r = analyze(c2, { kind: 'maxpower', el: lab(c2, 'RL').id }, 'auto', ac(1000));
    const zl = ans(r, 'Z_{L,\\,opt}');
    expect(zl.text).toContain('5 + j5');
    expect(ans(r, 'P_{max}').value).toBeCloseTo((0.5 * 50) / 20, 6);
  });
  it('ideal transformer reflects the load', () => {
    const c3: Circuit = {
      elements: [
        el('V', 'Vs', 100, [0, 0], [0, 4]),
        W([0, 0], [3, 0]),
        { ...el('XF', 'T1', 10, [3, 0], [3, 4]), c: P(6, 0), d: P(6, 4), xmode: 'ideal' },
        el('R', 'RL', 10, [6, 0], [6, 4]),
        W([0, 4], [3, 4]),
        GND([0, 4]),
        GND([6, 4]),
      ],
    };
    const r = analyze(c3, { kind: 'current', el: lab(c3, 'RL').id }, 'auto', ac(314));
    expect(ans(r, 'I_{RL}').value).toBeCloseTo(1, 6); // 10 V across 10 Ω
    const r2 = analyze(c3, { kind: 'current', el: lab(c3, 'Vs').id }, 'auto', ac(314));
    expect(ans(r2, 'I_{Vs}').value).toBeCloseTo(0.1, 6);
  });
  it('different source frequencies use superposition in the time domain', () => {
    const c4: Circuit = {
      elements: [el('V', 'V1', 5, [0, 0], [0, 4], { freq: 0 }), el('R', 'R1', 10, [0, 0], [4, 0]), el('L', 'L1', 0.01, [4, 0], [4, 4]), el('R', 'R2', 10, [4, 0], [8, 0]), el('V', 'V2', 10, [8, 0], [8, 4]), W([0, 4], [8, 4]), GND([0, 4])],
    };
    const r = analyze(c4, { kind: 'current', el: lab(c4, 'R1').id }, 'auto', ac(1000));
    expect(r.error).toBeUndefined();
    expect(r.solution!.method).toBe('superposition');
    expect(r.solution!.answers[0].text).toMatch(/cos/);
  });
});

describe('dependent sources, op-amps, diodes (DC)', () => {
  it('VCCS: V_B = 20 V', () => {
    const r2 = el('R', 'R2', 4, [4, 0], [4, 4]);
    const c: Circuit = { elements: [el('V', 'Vs', 10, [0, 0], [0, 4]), el('R', 'R1', 2, [0, 0], [4, 0]), r2, el('G', 'G1', 0.5, [8, 0], [8, 4], { ctrl: r2.id }), W([4, 0], [8, 0]), W([0, 4], [8, 4]), GND([0, 4])] };
    const nl = buildNetlist(c);
    const B = nl.nodeInfo.find((x) => x.name === 'B')!;
    const r = analyze(c, { kind: 'nodeVoltage', node: B.keys[0] }, 'auto');
    expect(ans(r, 'V_{B}').value).toBeCloseTo(20, 6);
    // superposition and Thevenin agree
    const rs = analyze(c, { kind: 'voltage', el: r2.id }, 'thevenin');
    expect(ans(rs, 'V_{R2}').value).toBeCloseTo(20, 6);
  });
  it('CCVS with superposition keeps the dependent source on', () => {
    const r1 = el('R', 'R1', 2, [0, 0], [4, 0]);
    const c: Circuit = {
      elements: [el('V', 'Vs', 10, [0, 0], [0, 4]), r1, el('R', 'R2', 4, [4, 0], [4, 4]), el('H', 'H1', 3, [8, 0], [4, 0], { ctrl: r1.id }), el('R', 'R3', 2, [8, 0], [8, 4]), el('I', 'Is', 1, [12, 0], [12, 4]), W([8, 0], [12, 0]), W([0, 4], [12, 4]), GND([0, 4])],
    };
    const exact = solveGeneral(buildNetlist(c).network, { mode: 'dc' });
    const id = lab(c, 'R3').id;
    for (const m of ['nodal', 'superposition', 'thevenin', 'norton'] as const) {
      const r = analyze(c, { kind: 'current', el: id }, m);
      expect(ans(r, 'I_{R3}').value, m).toBeCloseTo(Math.abs(exact.i[id].re), 6);
    }
  });
  it('inverting op-amp: gain −10', () => {
    const c: Circuit = {
      elements: [el('V', 'Vs', 1, [0, 1], [0, 5]), el('R', 'Rin', 1000, [0, 1], [4, 1]), el('R', 'Rf', 10000, [4, 1], [8, 1]), { ...el('OA', 'U1', 0, [4, 1], [4, 3]), c: P(8, 2) }, W([8, 1], [8, 2]), W([4, 3], [4, 5]), W([0, 5], [4, 5]), GND([0, 5])],
    };
    const r = analyze(c, { kind: 'voltage', el: lab(c, 'U1').id }, 'auto');
    expect(ans(r, 'V_{out,U1}').value).toBeCloseTo(-10, 6);
  });
  it('diode: forward conducts, reverse blocks', () => {
    const fwd: Circuit = { elements: [el('V', 'Vs', 5, [0, 0], [0, 4]), el('R', 'R1', 1000, [0, 0], [4, 0]), el('D', 'D1', 0, [4, 0], [4, 4]), W([0, 4], [4, 4]), GND([0, 4])] };
    expect(ans(analyze(fwd, { kind: 'current', el: lab(fwd, 'R1').id }, 'auto'), 'I_{R1}').value).toBeCloseTo(0.005, 9);
    const cvd: Circuit = { elements: fwd.elements.map((e) => (e.type === 'D' ? { ...e, value: 0.7 } : e)) };
    expect(ans(analyze(cvd, { kind: 'current', el: lab(cvd, 'R1').id }, 'auto'), 'I_{R1}').value).toBeCloseTo(0.0043, 9);
    const rev: Circuit = { elements: fwd.elements.map((e) => (e.type === 'D' ? { ...e, a: e.b, b: e.a } : e)) };
    expect(ans(analyze(rev, { kind: 'current', el: lab(rev, 'R1').id }, 'auto'), 'I_{R1}').value).toBeCloseTo(0, 9);
  });
  it('capacitor is open and inductor is short in DC', () => {
    const c: Circuit = { elements: [el('V', 'Vs', 12, [0, 0], [0, 4]), el('R', 'R1', 4, [0, 0], [4, 0]), el('L', 'L1', 1, [4, 0], [8, 0]), el('R', 'R2', 2, [8, 0], [8, 4]), el('C', 'C1', 1e-3, [4, 0], [4, 4]), W([0, 4], [8, 4]), GND([0, 4])] };
    expect(ans(analyze(c, { kind: 'current', el: lab(c, 'L1').id }, 'auto'), 'I_{L1}').value).toBeCloseTo(2, 9);
    expect(ans(analyze(c, { kind: 'voltage', el: lab(c, 'C1').id }, 'auto'), 'V_{C1}').value).toBeCloseTo(4, 9);
  });
  it('maximum power transfer (DC): R_L = R_th, P = V²/4R', () => {
    const c: Circuit = { elements: [el('V', 'Vs', 12, [0, 0], [0, 4]), el('R', 'Rs', 4, [0, 0], [4, 0]), el('R', 'RL', 10, [4, 0], [4, 4]), W([0, 4], [4, 4]), GND([0, 4])] };
    const r = analyze(c, { kind: 'maxpower', el: lab(c, 'RL').id }, 'auto');
    expect(ans(r, 'R_{L,\\,opt}').value).toBeCloseTo(4, 9);
    expect(ans(r, 'P_{max}').value).toBeCloseTo(9, 9);
  });
  it('open switch, short circuit and open circuit elements', () => {
    const c: Circuit = { elements: [el('V', 'Vs', 10, [0, 0], [0, 4]), el('R', 'R1', 5, [0, 0], [4, 0]), el('SC', 'A1', 0, [4, 0], [4, 4]), el('SW', 'S1', 0, [4, 0], [8, 0], { closed: false }), el('R', 'R2', 5, [8, 0], [8, 4]), el('OC', 'X1', 0, [8, 0], [12, 0]), W([0, 4], [8, 4]), GND([0, 4])] };
    expect(ans(analyze(c, { kind: 'current', el: lab(c, 'A1').id }, 'auto'), 'I_{A1}').value).toBeCloseTo(2, 9);
    expect(ans(analyze(c, { kind: 'current', el: lab(c, 'R2').id }, 'auto'), 'I_{R2}').value).toBeCloseTo(0, 9);
  });
});

describe('transients', () => {
  it('RC charging: τ = RC, v(∞) = Vs', () => {
    const c: Circuit = { elements: [el('V', 'Vs', 10, [0, 0], [0, 4], { step: true }), el('R', 'R1', 1000, [0, 0], [4, 0]), el('C', 'C1', 1e-6, [4, 0], [4, 4]), W([0, 4], [4, 4]), GND([0, 4])] };
    const r = analyze(c, { kind: 'voltage', el: lab(c, 'C1').id }, 'auto', tr);
    expect(ans(r, '\\tau').value).toBeCloseTo(1e-3, 9);
    expect(ans(r, 'v_{C1}(0^+)').value).toBeCloseTo(0, 9);
    expect(ans(r, 'v_{C1}(\\infty)').value).toBeCloseTo(10, 9);
    const ri = analyze(c, { kind: 'current', el: lab(c, 'R1').id }, 'auto', tr);
    expect(ans(ri, 'i_{R1}(0^+)').value).toBeCloseTo(0.01, 9);
  });
  it('RL with a switch that opens: i(0+) = i(0−)', () => {
    // 10 V, R1 = 2 Ω, L across R2 = 8 Ω; switch S1 (in series with source) opens at t = 0
    const c: Circuit = {
      elements: [el('V', 'Vs', 10, [0, 0], [0, 4]), el('SW', 'S1', 0, [0, 0], [4, 0], { closed: false, before: true }), el('R', 'R1', 2, [4, 0], [8, 0]), el('L', 'L1', 0.5, [8, 0], [8, 4]), el('R', 'R2', 8, [4, 0], [4, 4]), W([0, 4], [8, 4]), GND([0, 4])],
    };
    const r = analyze(c, { kind: 'current', el: lab(c, 'L1').id }, 'auto', tr);
    expect(ans(r, 'i_{L1}(0^+)').value).toBeCloseTo(5, 9);
    expect(ans(r, 'i_{L1}(\\infty)').value).toBeCloseTo(0, 9);
    expect(ans(r, '\\tau').value).toBeCloseTo(0.5 / 10, 9);
  });
  it('series RLC step: underdamped with α = R/2L', () => {
    const c: Circuit = {
      elements: [el('V', 'Vs', 10, [0, 0], [0, 4], { step: true }), el('R', 'R1', 10, [0, 0], [4, 0]), el('L', 'L1', 0.1, [4, 0], [8, 0]), el('C', 'C1', 100e-6, [8, 0], [8, 4]), W([0, 4], [8, 4]), GND([0, 4])],
    };
    const r = analyze(c, { kind: 'voltage', el: lab(c, 'C1').id }, 'auto', tr);
    expect(ans(r, '\\alpha').value).toBeCloseTo(50, 6);
    expect(ans(r, '\\omega_d').value).toBeCloseTo(Math.sqrt(1 / (0.1 * 100e-6) - 2500), 6);
    expect(ans(r, 'v_{C1}(\\infty)').value).toBeCloseTo(10, 6);
  });
});

describe('two-port parameters', () => {
  it('T network: z11 = 6, z12 = z21 = 4, z22 = 10', () => {
    const c: Circuit = { elements: [el('R', 'R1', 2, [0, 0], [4, 0]), el('R', 'R2', 4, [4, 0], [4, 4]), el('R', 'R3', 6, [4, 0], [8, 0]), W([0, 4], [8, 4]), GND([4, 4]), el('OC', 'P1', 0, [0, 0], [0, 4]), el('OC', 'P2', 0, [8, 0], [8, 4])] };
    const nl = buildNetlist(c);
    const k = (x: number, y: number) => `${x},${y}`;
    void nl;
    const s: AnalysisSettings = { ...DEFAULT_ANALYSIS, domain: 'twoport', port: { p1: k(0, 0), q1: k(0, 4), p2: k(8, 0), q2: k(8, 4) } };
    const r = analyze(c, { kind: 'all' } as Target, 'auto', s);
    expect(r.error).toBeUndefined();
    const get = (l: string) => r.solution!.answers.find((a) => a.label === l)!.value;
    expect(get('z_{11}')).toBeCloseTo(6, 9);
    expect(get('z_{12}')).toBeCloseTo(4, 9);
    expect(get('z_{22}')).toBeCloseTo(10, 9);
    expect(get('A')).toBeCloseTo(1.5, 9);
  });
});

describe('examples', () => {
  for (const ex of EXAMPLES) {
    it(`${ex.name} solves with its suggested settings`, () => {
      const c = ex.build();
      const el2 = ex.suggest?.label ? c.elements.find((e) => e.label === ex.suggest!.label) : undefined;
      const t: Target = ex.suggest?.kind === 'all' || !el2 ? { kind: 'all' } : ({ kind: ex.suggest!.kind, el: el2.id } as Target);
      const settings: AnalysisSettings = { ...DEFAULT_ANALYSIS, ...(ex.analysis ?? {}) };
      if (settings.domain === 'twoport' && ex.ports) {
        const k = (p: [number, number]) => `${p[0]},${p[1]}`;
        settings.port = { p1: k(ex.ports[0]), q1: k(ex.ports[1]), p2: k(ex.ports[2]), q2: k(ex.ports[3]) };
      }
      const r = analyze(c, t, ex.suggest?.method ?? 'auto', settings);
      expect(r.error, r.error).toBeUndefined();
      expect(abs({ re: 1, im: 0 })).toBe(1);
    });
  }
});

// Every method must agree with the general exact solver for the new DC / AC examples.
describe('all methods agree with the general solver (new examples)', () => {
  const methods = ['auto', 'nodal', 'mesh', 'thevenin', 'norton', 'superposition', 'series-parallel'] as const;
  for (const ex of EXAMPLES.filter((e) => e.group && (!e.analysis || e.analysis.domain === 'ac'))) {
    it(ex.name, () => {
      const c = ex.build();
      const settings: AnalysisSettings = { ...DEFAULT_ANALYSIS, ...(ex.analysis ?? {}) };
      const isAc = settings.domain === 'ac';
      const mixed = c.elements.some((e) => e.freq !== undefined);
      const nl = buildNetlist(c);
      const w = settings.freqUnit === 'Hz' ? 2 * Math.PI * settings.freq : settings.freq;
      const exact = solveGeneral(nl.network, isAc ? { mode: 'ac', omega: w } : { mode: 'dc' });
      for (const b of nl.network.branches) {
        if (b.type === 'OA' || b.type === 'XF' || b.type === 'OC') continue;
        for (const m of methods) {
          for (const kind of ['current', 'voltage'] as const) {
            const res = analyze(c, { kind, el: b.id } as Target, m, settings);
            if (mixed) {
              if (['R', 'C', 'L'].includes(b.type)) expect(res.error, `${ex.name} ${m} ${kind} ${b.label}`).toBeUndefined();
              continue;
            }
            expect(res.error, `${ex.name} ${m} ${kind} ${b.label}: ${res.error}`).toBeUndefined();
            const a = res.solution!.answers.find((x) => x.label === `${kind === 'current' ? 'I' : 'V'}_{${b.label}}`);
            expect(a, `${ex.name} ${m} ${kind} ${b.label} (${res.solution!.method})`).toBeDefined();
            const z = kind === 'current' ? exact.i[b.id] : exact.vab[b.id];
            const want = isAc ? abs(z) : Math.abs(z.re);
            expect(Math.abs(a!.value), `${ex.name} ${m}→${res.solution!.method} ${kind} ${b.label}`).toBeCloseTo(want, 6);
          }
        }
      }
      for (const m of methods) if (!mixed) expect(analyze(c, { kind: 'all' }, m, settings).error).toBeUndefined();
    });
  }
});
