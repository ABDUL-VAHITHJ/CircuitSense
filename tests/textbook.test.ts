import { describe, expect, it } from 'vitest';
import type { AnalysisSettings, Circuit, Element, ElementType } from '../src/model/types';
import { DEFAULT_ANALYSIS } from '../src/model/types';
import { analyze } from '../src/solver/analyze';

let n = 0;
const P = (x: number, y: number) => ({ x, y });
function el(type: ElementType, label: string, value: number, a: [number, number], b: [number, number], extra: Partial<Element> = {}): Element {
  return { id: `k${n++}`, type, label, value, a: P(...a), b: P(...b), ...extra };
}
const W = (a: [number, number], b: [number, number]) => el('W', '', 0, a, b);
const GND = (a: [number, number]) => el('GND', '', 0, a, a);
const dc: AnalysisSettings = { ...DEFAULT_ANALYSIS, domain: 'dc' };
const lab = (c: Circuit, l: string) => c.elements.find((e) => e.label === l)!;
const ans = (r: ReturnType<typeof analyze>, label: string) => {
  expect(r.error, r.error).toBeUndefined();
  const a = r.solution!.answers.find((x) => x.label === label);
  expect(a, `answer ${label} in ${r.solution!.answers.map((x) => x.label).join(', ')}`).toBeDefined();
  return a!;
};

describe('capacitors in DC (charge sharing)', () => {
  // the user's circuit: 30 V, C1 = 30 µF on top, C2 = 20 µF on the right, in series
  const c: Circuit = {
    elements: [el('V', 'V1', 30, [0, 0], [0, 4]), el('C', 'C1', 30e-6, [0, 0], [4, 0]), el('C', 'C2', 20e-6, [4, 0], [4, 4]), W([0, 4], [4, 4]), GND([0, 4])],
  };
  for (const m of ['auto', 'nodal'] as const)
    it(`series caps: V1 = 12 V, V2 = 18 V (${m})`, () => {
      expect(ans(analyze(c, { kind: 'voltage', el: lab(c, 'C1').id }, m, dc), 'V_{C1}').value).toBeCloseTo(12, 9);
      expect(ans(analyze(c, { kind: 'voltage', el: lab(c, 'C2').id }, m, dc), 'V_{C2}').value).toBeCloseTo(18, 9);
    });
});

const tr: AnalysisSettings = { ...DEFAULT_ANALYSIS, domain: 'transient' };

describe('capacitor network with one battery (C_eq, charge sharing)', () => {
  // 12 V, C1 = 6 µF in series with (C2 = 2 µF ∥ C3 = 4 µF): C_eq = 3 µF, Q = 36 µC, V_C1 = 6 V, V_C2 = V_C3 = 6 V
  const c: Circuit = {
    elements: [el('V', 'V1', 12, [0, 0], [0, 4]), el('C', 'C1', 6e-6, [0, 0], [4, 0]), el('C', 'C2', 2e-6, [4, 0], [4, 4]), el('C', 'C3', 4e-6, [8, 0], [8, 4]), W([4, 0], [8, 0]), W([4, 4], [8, 4]), W([0, 4], [4, 4]), GND([0, 4])],
  };
  it('voltages, charges and energy', () => {
    const r = analyze(c, { kind: 'voltage', el: lab(c, 'C2').id }, 'auto', dc);
    expect(ans(r, 'V_{C2}').value).toBeCloseTo(6, 9);
    expect(ans(r, 'Q_{C2}').value).toBeCloseTo(12e-6, 12);
    expect(ans(r, 'W_{C2}').value).toBeCloseTo(36e-6, 12);
    expect(r.solution!.steps.some((s) => s.title === 'Total charge from the battery')).toBe(true);
    const r1 = analyze(c, { kind: 'voltage', el: lab(c, 'C1').id }, 'auto', dc);
    expect(ans(r1, 'V_{C1}').value).toBeCloseTo(6, 9);
    expect(ans(r1, 'Q_{C1}').value).toBeCloseTo(36e-6, 12);
  });
});

describe('inductors in DC (flux sharing)', () => {
  // 12 V, R = 4 Ω, L1 = 2 H ∥ L2 = 6 H: I = 3 A, i_L1 = 3·6/8 = 2.25 A, i_L2 = 0.75 A
  const c: Circuit = {
    elements: [el('V', 'V1', 12, [0, 0], [0, 4]), el('R', 'R1', 4, [0, 0], [4, 0]), el('L', 'L1', 2, [4, 0], [4, 4]), el('L', 'L2', 6, [8, 0], [8, 4]), W([4, 0], [8, 0]), W([4, 4], [8, 4]), W([0, 4], [4, 4]), GND([0, 4])],
  };
  it('parallel inductors split the current inversely to L', () => {
    expect(ans(analyze(c, { kind: 'current', el: lab(c, 'L1').id }, 'auto', dc), 'I_{L1}').value).toBeCloseTo(2.25, 9);
    expect(ans(analyze(c, { kind: 'current', el: lab(c, 'L2').id }, 'auto', dc), 'I_{L2}').value).toBeCloseTo(0.75, 9);
  });
});

describe('transients with several capacitors / inductors', () => {
  const stepV = (v: number) => el('V', 'Vs', v, [0, 0], [0, 4], { step: true });
  it('RC with C1 ∥ C2: τ = R(C1 + C2)', () => {
    const c: Circuit = { elements: [stepV(10), el('R', 'R1', 1000, [0, 0], [4, 0]), el('C', 'C1', 1e-6, [4, 0], [4, 4]), el('C', 'C2', 3e-6, [8, 0], [8, 4]), W([4, 0], [8, 0]), W([4, 4], [8, 4]), W([0, 4], [4, 4]), GND([0, 4])] };
    const r = analyze(c, { kind: 'voltage', el: lab(c, 'C2').id }, 'auto', tr);
    expect(ans(r, '\\tau').value).toBeCloseTo(4e-3, 9);
    expect(ans(r, 'v_{C2}(\\infty)').value).toBeCloseTo(10, 6);
    expect(ans(r, 'v_{C2}(0^+)').value).toBeCloseTo(0, 9);
    // current into C1 at 0+: total 10 mA, C1 takes a quarter
    const ri = analyze(c, { kind: 'current', el: lab(c, 'C1').id }, 'auto', tr);
    expect(ans(ri, 'i_{C1}(0^+)').value).toBeCloseTo(2.5e-3, 9);
  });
  it('RC with C1, C2 in series: τ = R·C1C2/(C1+C2), voltages share 1/C', () => {
    const c: Circuit = { elements: [stepV(9), el('R', 'R1', 1000, [0, 0], [4, 0]), el('C', 'C1', 1e-6, [4, 0], [8, 0]), el('C', 'C2', 2e-6, [8, 0], [8, 4]), W([0, 4], [8, 4]), GND([0, 4])] };
    const r = analyze(c, { kind: 'voltage', el: lab(c, 'C1').id }, 'auto', tr);
    expect(ans(r, '\\tau').value).toBeCloseTo((1000 * 2e-6) / 3, 9);
    expect(ans(r, 'v_{C1}(\\infty)').value).toBeCloseTo(6, 6);
    const r2 = analyze(c, { kind: 'voltage', el: lab(c, 'C2').id }, 'auto', tr);
    expect(ans(r2, 'v_{C2}(\\infty)').value).toBeCloseTo(3, 6);
  });
  it('RL with L1, L2 in series: τ = (L1+L2)/R', () => {
    const c: Circuit = { elements: [stepV(10), el('R', 'R1', 10, [0, 0], [4, 0]), el('L', 'L1', 0.2, [4, 0], [8, 0]), el('L', 'L2', 0.3, [8, 0], [8, 4]), W([0, 4], [8, 4]), GND([0, 4])] };
    const r = analyze(c, { kind: 'current', el: lab(c, 'L1').id }, 'auto', tr);
    expect(ans(r, '\\tau').value).toBeCloseTo(0.05, 9);
    expect(ans(r, 'i_{L1}(\\infty)').value).toBeCloseTo(1, 6);
  });
  it('RL with L1 ∥ L2: currents split by flux', () => {
    const c: Circuit = { elements: [stepV(10), el('R', 'R1', 10, [0, 0], [4, 0]), el('L', 'L1', 1, [4, 0], [4, 4]), el('L', 'L2', 3, [8, 0], [8, 4]), W([4, 0], [8, 0]), W([4, 4], [8, 4]), W([0, 4], [4, 4]), GND([0, 4])] };
    const r = analyze(c, { kind: 'current', el: lab(c, 'L1').id }, 'auto', tr);
    expect(ans(r, '\\tau').value).toBeCloseTo(0.75 / 10, 9);
    expect(ans(r, 'i_{L1}(\\infty)').value).toBeCloseTo(0.75, 6);
  });
});

describe('equivalent C, L and bridge R between two nodes', () => {
  const key = (x: number, y: number) => `${x},${y}`;
  it('C_eq of C1 in series with (C2 ∥ C3)', () => {
    const c: Circuit = { elements: [el('C', 'C1', 6e-6, [0, 0], [4, 0]), el('C', 'C2', 2e-6, [4, 0], [4, 4]), el('C', 'C3', 4e-6, [8, 0], [8, 4]), W([4, 0], [8, 0]), W([4, 4], [8, 4]), W([0, 4], [4, 4]), GND([0, 4])] };
    const r = analyze(c, { kind: 'req', p: key(0, 0), q: key(0, 4) }, 'auto', dc);
    expect(r.error, r.error).toBeUndefined();
    expect(r.solution!.answers[0].value).toBeCloseTo(3e-6, 12);
    expect(r.solution!.answers[0].unit).toBe('F');
  });
  it('L_eq of L1 + (L2 ∥ L3)', () => {
    const c: Circuit = { elements: [el('L', 'L1', 2, [0, 0], [4, 0]), el('L', 'L2', 3, [4, 0], [4, 4]), el('L', 'L3', 6, [8, 0], [8, 4]), W([4, 0], [8, 0]), W([4, 4], [8, 4]), W([0, 4], [4, 4]), GND([0, 4])] };
    const r = analyze(c, { kind: 'req', p: key(0, 0), q: key(0, 4) }, 'auto', dc);
    expect(r.error, r.error).toBeUndefined();
    expect(r.solution!.answers[0].value).toBeCloseTo(4, 9);
  });
  it('unbalanced Wheatstone bridge reduced with delta-wye', () => {
    // A=(0,0) top, B=(4,-?)… square: A(0,0), C(4,0) left/right? use diamond on a grid:
    // A(0,4)  P(4,0)  Q(4,8)  B(8,4); R1 A-P 10, R2 A-Q 20, R3 P-B 30, R4 Q-B 40, R5 P-Q 50
    const c: Circuit = {
      elements: [
        el('R', 'R1', 10, [0, 4], [4, 0]), el('R', 'R2', 20, [0, 4], [4, 8]), el('R', 'R3', 30, [4, 0], [8, 4]), el('R', 'R4', 40, [4, 8], [8, 4]), el('R', 'R5', 50, [4, 0], [4, 8]), GND([8, 4]),
      ],
    };
    const r = analyze(c, { kind: 'req', p: key(0, 4), q: key(8, 4) }, 'auto', dc);
    expect(r.error, r.error).toBeUndefined();
    // exact value from nodal analysis with a 1 A test source
    const g1 = 1 / 10, g2 = 1 / 20, g3 = 1 / 30, g4 = 1 / 40, g5 = 1 / 50;
    // unknowns VA, VP, VQ (B = 0), inject 1 A at A
    const M = [
      [g1 + g2, -g1, -g2],
      [-g1, g1 + g3 + g5, -g5],
      [-g2, -g5, g2 + g4 + g5],
    ];
    const det = (m: number[][]) => m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1]) - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0]) + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]);
    const VA = det([[1, M[0][1], M[0][2]], [0, M[1][1], M[1][2]], [0, M[2][1], M[2][2]]]) / det(M);
    expect(r.solution!.answers[0].value).toBeCloseTo(VA, 9);
    expect(r.solution!.steps.some((s) => s.title.startsWith('Delta → wye'))).toBe(true);
  });
});

describe("Millman's theorem (two main nodes)", () => {
  // three branches between A (top) and ground: 10 V + 2 Ω, 4 Ω, 6 V + 3 Ω (both + toward A)
  const c: Circuit = {
    elements: [
      el('V', 'V1', 10, [0, 2], [0, 6]), el('R', 'R1', 2, [0, 0], [0, 2]), W([0, 0], [4, 0]),
      el('R', 'R2', 4, [4, 0], [4, 6]),
      W([4, 0], [8, 0]), el('R', 'R3', 3, [8, 0], [8, 2]), el('V', 'V2', 6, [8, 2], [8, 6]),
      W([0, 6], [8, 6]), GND([4, 6]),
    ],
  };
  it('Auto picks Millman and gets V_A', () => {
    const r = analyze(c, { kind: 'voltage', el: lab(c, 'R2').id }, 'auto', dc);
    expect(r.error, r.error).toBeUndefined();
    expect(r.solution!.method).toBe('millman');
    expect(ans(r, 'V_{R2}').value).toBeCloseTo(7 / (13 / 12), 9);
  });
});
