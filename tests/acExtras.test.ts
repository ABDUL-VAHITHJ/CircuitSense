import { describe, expect, it } from 'vitest';
import type { AnalysisSettings, Circuit, Element, ElementType } from '../src/model/types';
import { DEFAULT_ANALYSIS } from '../src/model/types';
import { analyze } from '../src/solver/analyze';
import type { Step } from '../src/solver/types';

let n = 0;
const P = (x: number, y: number) => ({ x, y });
function el(type: ElementType, label: string, value: number, a: [number, number], b: [number, number], extra: Partial<Element> = {}): Element {
  return { id: `a${n++}`, type, label, value, a: P(...a), b: P(...b), ...extra };
}
const W = (a: [number, number], b: [number, number]) => el('W', '', 0, a, b);
const GND = (a: [number, number]) => el('GND', '', 0, a, a);
const ac = (freq: number, rms = false): AnalysisSettings => ({ ...DEFAULT_ANALYSIS, domain: 'ac', freq, freqUnit: 'Hz', rms });
const lab = (c: Circuit, l: string) => c.elements.find((e) => e.label === l)!;
const ans = (r: ReturnType<typeof analyze>, label: string) => {
  expect(r.error, r.error).toBeUndefined();
  const a = r.solution!.answers.find((x) => x.label === label);
  expect(a, `answer ${label} in ${r.solution!.answers.map((x) => x.label).join(', ')}`).toBeDefined();
  return a!;
};
const step = (r: ReturnType<typeof analyze>, title: string): Step => {
  const s = r.solution!.steps.find((x) => x.title.startsWith(title));
  expect(s, `step "${title}" in ${r.solution!.steps.map((x) => x.title).join(' | ')}`).toBeDefined();
  return s!;
};

describe('resonance', () => {
  it('series RLC: f0, Q, band-pass response', () => {
    const c: Circuit = { elements: [el('V', 'Vs1', 10, [2, 2], [2, 7]), el('R', 'R1', 10, [2, 2], [6, 2]), el('L', 'L1', 0.05, [6, 2], [10, 2]), el('C', 'C1', 100e-6, [10, 2], [10, 7]), W([2, 7], [10, 7]), GND([2, 7])] };
    const all = analyze(c, { kind: 'all' }, 'auto', ac(50));
    const f0 = 1 / (2 * Math.PI * Math.sqrt(0.05 * 100e-6));
    expect(ans(all, 'f_0').value).toBeCloseTo(f0, 6);
    expect(ans(all, 'f_0').note).toContain('2.236');
    const s = step(all, 'Resonance (series RLC)');
    expect(s.text).toContain('below');
    // current of R1 is band-pass with BW = R/L = 200 rad/s
    const r = analyze(c, { kind: 'current', el: lab(c, 'R1').id }, 'auto', ac(50));
    const fr = step(r, 'Frequency response');
    expect(fr.text).toContain('band-pass');
    expect(fr.figure?.type === 'plot' && fr.figure.logX).toBe(true);
    const marks = fr.figure?.type === 'plot' ? fr.figure.marks!.filter((m) => m.label === 'f₁' || m.label === 'f₂').map((m) => m.x * 2 * Math.PI) : [];
    expect(marks.length).toBe(2);
    expect(marks[1] - marks[0]).toBeCloseTo(200, 6);
  });

  it('parallel RLC driven by a current source: Q = R√(C/L)', () => {
    const c: Circuit = {
      elements: [el('I', 'Is1', 1, [2, 2], [2, 7]), el('R', 'R1', 100, [6, 2], [6, 7]), el('L', 'L1', 0.01, [10, 2], [10, 7]), el('C', 'C1', 100e-6, [14, 2], [14, 7]), W([2, 2], [14, 2]), W([2, 7], [14, 7]), GND([2, 7])],
    };
    const r = analyze(c, { kind: 'all' }, 'auto', ac(100));
    expect(ans(r, 'f_0').value).toBeCloseTo(1000 / (2 * Math.PI), 6);
    expect(ans(r, 'f_0').note).toContain('Q = 10');
    step(r, 'Resonance (parallel RLC)');
  });

  it('general network: R in series with an LC tank resonates at 1/√(LC)', () => {
    const c: Circuit = {
      elements: [el('V', 'Vs1', 10, [2, 2], [2, 7]), el('R', 'R1', 50, [2, 2], [6, 2]), el('L', 'L1', 0.01, [6, 2], [6, 7]), el('C', 'C1', 1e-6, [10, 2], [10, 7]), W([6, 2], [10, 2]), W([2, 7], [10, 7]), GND([2, 7])],
    };
    const r = analyze(c, { kind: 'all' }, 'auto', ac(1000));
    expect(ans(r, 'f_0').value).toBeCloseTo(1 / (2 * Math.PI * Math.sqrt(0.01 * 1e-6)), 3);
    step(r, 'Resonance (unity power factor)');
  });
});

describe('frequency response', () => {
  it('RC low-pass: cut-off at 1/(2πRC)', () => {
    const c: Circuit = { elements: [el('V', 'Vs1', 1, [2, 2], [2, 7]), el('R', 'R1', 1000, [2, 2], [7, 2]), el('C', 'C1', 1e-6, [7, 2], [7, 7]), W([2, 7], [7, 7]), GND([2, 7])] };
    const r = analyze(c, { kind: 'voltage', el: lab(c, 'C1').id }, 'auto', ac(100));
    const fr = step(r, 'Frequency response');
    expect(fr.text).toContain('low-pass');
    const m = fr.figure?.type === 'plot' ? fr.figure.marks!.find((x) => x.label === '−3 dB')! : null;
    expect(m!.x).toBeCloseTo(1000 / (2 * Math.PI), 3);
    expect(m!.y).toBeCloseTo(1 / Math.SQRT2, 6);
  });
  it('RC high-pass (voltage across R)', () => {
    const c: Circuit = { elements: [el('V', 'Vs1', 1, [2, 2], [2, 7]), el('C', 'C1', 1e-6, [2, 2], [7, 2]), el('R', 'R1', 1000, [7, 2], [7, 7]), W([2, 7], [7, 7]), GND([2, 7])] };
    const r = analyze(c, { kind: 'voltage', el: lab(c, 'R1').id }, 'auto', ac(100));
    const fr = step(r, 'Frequency response');
    expect(fr.text).toContain('high-pass');
    const m = fr.figure?.type === 'plot' ? fr.figure.marks!.find((x) => x.label === '−3 dB')! : null;
    expect(m!.x).toBeCloseTo(1000 / (2 * Math.PI), 3);
  });
});

describe('power factor correction', () => {
  // 230 V rms, 50 Hz, R = 10 Ω in series with L = 50 mH
  const build = (cap?: number): Circuit => ({
    elements: [
      el('V', 'Vs1', 230, [2, 2], [2, 7]),
      el('R', 'R1', 10, [2, 2], [6, 2]),
      el('L', 'L1', 0.05, [6, 2], [6, 7]),
      W([2, 7], [6, 7]),
      GND([2, 7]),
      ...(cap ? [el('C', 'Cpf', cap, [2, 2], [-2, 2]), W([-2, 2], [-2, 7]), W([-2, 7], [2, 7])] : []),
    ],
  });
  it('finds pf, then the capacitor that makes it 1', () => {
    const r = analyze(build(), { kind: 'all' }, 'auto', ac(50, true));
    const w = 2 * Math.PI * 50;
    const z = Math.hypot(10, w * 0.05);
    expect(ans(r, '\\text{pf}').value).toBeCloseTo(10 / z, 9);
    expect(ans(r, '\\text{pf}').note).toBe('lagging');
    const I = 230 / z;
    const Q = I * I * w * 0.05;
    const C = ans(r, 'C_{pf=1}').value;
    expect(C).toBeCloseTo(Q / (w * 230 * 230), 12);
    step(r, 'Power factor and its correction');
    // put that capacitor across the source: the pf becomes 1
    const r2 = analyze(build(C), { kind: 'all' }, 'auto', ac(50, true));
    expect(ans(r2, '\\text{pf}').value).toBeCloseTo(1, 9);
  });
  it('shows pf for a power target on the source', () => {
    const c = build();
    const r = analyze(c, { kind: 'power', el: lab(c, 'Vs1').id }, 'auto', ac(50, true));
    expect(r.solution!.answers.some((a) => a.label === 'C_{pf=1}')).toBe(true);
  });
});

describe('three-phase', () => {
  // balanced Y-Y: 120 V rms phase, 60 Hz, each phase R = 10 Ω + L = 20 mH
  const phase = (x: number, label: string, ph: number) => [
    el('V', `V${label}`, 120, [x, 0], [x, 8], { phase: ph }),
    el('R', `R${label}`, 10, [x, 0], [x + 4, 0]),
    el('L', `L${label}`, 0.02, [x + 4, 0], [x + 4, 8]),
  ];
  const c: Circuit = { elements: [...phase(0, 'a', 0), ...phase(6, 'b', -120), ...phase(12, 'c', 120), W([0, 8], [16, 8]), GND([0, 8])] };
  it('line voltage √3·Vp, zero neutral current, total power 3·I²R', () => {
    const r = analyze(c, { kind: 'all' }, 'auto', ac(60, true));
    expect(ans(r, 'V_L').value).toBeCloseTo(120 * Math.sqrt(3), 6);
    const w = 2 * Math.PI * 60;
    const I = 120 / Math.hypot(10, w * 0.02);
    expect(ans(r, 'P_{3\\phi}').value).toBeCloseTo(3 * I * I * 10, 6);
    expect(step(r, 'Balanced three-phase').text).toContain('balanced');
  });
});

describe('Auto analysis picks the domain', () => {
  const auto: AnalysisSettings = { ...DEFAULT_ANALYSIS, domain: 'auto' };
  it('plain battery + capacitors → DC (the 30 V / 30 µF / 20 µF circuit)', () => {
    const c: Circuit = { elements: [el('V', 'V1', 30, [0, 0], [0, 4]), el('C', 'C1', 30e-6, [0, 0], [4, 0]), el('C', 'C2', 20e-6, [4, 0], [4, 4]), W([0, 4], [4, 4]), GND([0, 4])] };
    const r = analyze(c, { kind: 'voltage', el: lab(c, 'C1').id }, 'auto', auto);
    expect(ans(r, 'V_{C1}').value).toBeCloseTo(12, 9);
    expect(r.solution!.why).toContain('Auto → DC');
    expect(r.solution!.domainLabel).toMatch(/^Auto → DC/);
  });
  it('step source with a capacitor → transient', () => {
    const c: Circuit = { elements: [el('V', 'Vs1', 10, [2, 2], [2, 7], { step: true }), el('R', 'R1', 1000, [2, 2], [7, 2]), el('C', 'C1', 1e-6, [7, 2], [7, 7]), W([2, 7], [7, 7]), GND([2, 7])] };
    const r = analyze(c, { kind: 'voltage', el: lab(c, 'C1').id }, 'auto', auto);
    expect(r.error).toBeUndefined();
    expect(r.solution!.why).toContain('Auto → Transient');
    expect(r.solution!.why).toContain('RC');
  });
  it('source with its own frequency → AC at that frequency', () => {
    const c: Circuit = { elements: [el('V', 'Vs1', 10, [2, 2], [2, 7], { freq: 60 }), el('R', 'R1', 10, [2, 2], [6, 2]), el('L', 'L1', 0.05, [6, 2], [6, 7]), W([2, 7], [6, 7]), GND([2, 7])] };
    const r = analyze(c, { kind: 'current', el: lab(c, 'R1').id }, 'auto', auto);
    expect(r.solution!.why).toContain('Auto → AC');
    expect(r.solution!.domainLabel).toContain('60 Hz');
    const z = Math.hypot(10, 2 * Math.PI * 60 * 0.05);
    expect(ans(r, 'I_{R1}').value).toBeCloseTo(10 / z, 9);
  });
  it('switch with no storage → DC after switching, with a note', () => {
    const c: Circuit = { elements: [el('V', 'Vs1', 10, [2, 2], [2, 7]), el('SW', 'S1', 0, [2, 2], [6, 2], { closed: true, before: false }), el('R', 'R1', 5, [6, 2], [6, 7]), W([2, 7], [6, 7]), GND([2, 7])] };
    const r = analyze(c, { kind: 'current', el: lab(c, 'R1').id }, 'auto', auto);
    expect(r.solution!.why).toContain('after the switching');
    expect(ans(r, 'I_{R1}').value).toBeCloseTo(2, 9);
  });
});
