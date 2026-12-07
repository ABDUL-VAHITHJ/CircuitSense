import { describe, expect, it } from 'vitest';
import { fromInterpretation, type Interpretation } from '../src/model/fromAI';
import { analyze } from '../src/solver/analyze';

// What Claude might return for a simple 2-mesh textbook circuit (coordinates deliberately tight).
const reading: Interpretation = {
  description: 'A 12 V source with 6 Ω in series feeding 3 Ω in parallel with 2 Ω.',
  points: [
    { id: 'p1', x: 0, y: 0 },
    { id: 'p2', x: 2, y: 0 },
    { id: 'p3', x: 4, y: 0 },
    { id: 'p4', x: 0, y: 2 },
    { id: 'p5', x: 2, y: 2 },
    { id: 'p6', x: 4, y: 2 },
  ],
  components: [
    { kind: 'voltage_source', label: 'V1', value: 12, from: 'p1', to: 'p4' },
    { kind: 'resistor', label: 'R1', value: 6, from: 'p1', to: 'p2' },
    { kind: 'resistor', label: 'R2', value: 3, from: 'p2', to: 'p5' },
    { kind: 'wire', label: '', value: null, from: 'p2', to: 'p3' },
    { kind: 'resistor', label: '', value: null, from: 'p3', to: 'p6' },
    { kind: 'wire', label: '', value: null, from: 'p4', to: 'p5' },
    { kind: 'wire', label: '', value: null, from: 'p5', to: 'p6' },
    { kind: 'ground', label: '', value: null, from: 'p4', to: 'p4' },
  ],
  terminal_labels: [],
  unsupported: [],
  uncertain: ['The value of the right resistor is blurry.'],
  question: 'Find the current through the 3 Ω resistor.',
  suggested_target: { kind: 'current', element_label: 'R2', point1: null, point2: null },
  suggested_method: 'mesh',
};

describe('image reading -> editable circuit', () => {
  it('converts, scales and keeps the suggested question', () => {
    const r = fromInterpretation(reading);
    const comps = r.circuit.elements.filter((e) => e.type === 'R' || e.type === 'V');
    expect(comps.length).toBe(4);
    // components stretched to at least 3 grid units
    for (const e of comps) expect(Math.max(Math.abs(e.a.x - e.b.x), Math.abs(e.a.y - e.b.y))).toBeGreaterThanOrEqual(3);
    // missing value got a default and a note
    expect(r.notes.some((n) => n.includes('not readable'))).toBe(true);
    expect(r.method).toBe('mesh');
    expect(r.target?.kind).toBe('current');
    const res = analyze(r.circuit, r.target!, r.method!);
    expect(res.error).toBeUndefined();
    // 12 V, 6 Ω + (3 || 1) = 6.75 Ω -> 1.7778 A total; I_R2 = 1.7778 * 1/4 = 0.4444 A
    expect(res.solution!.answers[0].value).toBeCloseTo((12 / 6.75) * 0.25, 6);
  });
});
