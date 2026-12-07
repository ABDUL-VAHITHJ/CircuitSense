import { describe, expect, it } from 'vitest';
import { EXAMPLES } from '../src/model/examples';
import { buildNetlist } from '../src/model/netlist';
import type { Method, Target } from '../src/model/types';
import { analyze } from '../src/solver/analyze';
import { findMeshes } from '../src/solver/planar';
import { solveMna } from '../src/solver/mna';
import { parseValue, texEng } from '../src/model/units';

const byLabel = (c: ReturnType<(typeof EXAMPLES)[0]['build']>, l: string) => c.elements.find((e) => e.label === l)!;

describe('units', () => {
  it('parses engineering values', () => {
    expect(parseValue('4.7k')).toBeCloseTo(4700);
    expect(parseValue('10 mA')).toBeCloseTo(0.01);
    expect(parseValue('2.2kΩ')).toBeCloseTo(2200);
    expect(parseValue('1meg')).toBeCloseTo(1e6);
    expect(parseValue('abc')).toBeNaN();
    expect(texEng(0.0025, 'A')).toBe('2.5\\,\\text{m}\\text{A}');
  });
});

describe('textbook circuits (checked by hand)', () => {
  it('nodal warm-up: V_B = 70/11', () => {
    const c = EXAMPLES[0].build();
    const nl = buildNetlist(c);
    const r = solveMna(nl.network);
    const B = nl.nodeInfo.find((n) => n.name === 'B')!;
    expect(r.v[B.id]).toBeCloseTo(70 / 11, 6);
  });
  it('ladder: total current 3 A, I_R4 = 2 A', () => {
    const c = EXAMPLES[1].build();
    const res = analyze(c, { kind: 'current', el: byLabel(c, 'R4').id }, 'auto');
    expect(res.solution!.method).toBe('series-parallel');
    expect(res.solution!.answers[0].value).toBeCloseTo(2, 6);
  });
  it('supermesh: I2 = 8/3 A through R3', () => {
    const c = EXAMPLES[3].build();
    const res = analyze(c, { kind: 'current', el: byLabel(c, 'R3').id }, 'mesh');
    expect(res.solution!.method).toBe('mesh');
    expect(res.solution!.answers[0].value).toBeCloseTo(8 / 3, 6);
  });
  it('bridge: Thevenin gives I_RL ≈ 28.17 mA', () => {
    const c = EXAMPLES[4].build();
    const res = analyze(c, { kind: 'current', el: byLabel(c, 'RL').id }, 'thevenin');
    const s = res.solution!;
    const vth = s.answers.find((a) => a.label === 'V_{th}')!.value;
    const rth = s.answers.find((a) => a.label === 'R_{th}')!.value;
    expect(vth).toBeCloseTo(20 / 3 - 40 / 7, 6);
    expect(rth).toBeCloseTo(20 / 3 + 120 / 7, 6);
    const il = s.answers.find((a) => a.label === 'I_{RL}')!.value;
    expect(il).toBeCloseTo((20 / 3 - 40 / 7) / (20 / 3 + 120 / 7 + 10), 6);
  });
});

describe('mesh finder', () => {
  it('finds the right number of meshes', () => {
    expect(findMeshes(EXAMPLES[0].build()).faces.length).toBe(2);
    expect(findMeshes(EXAMPLES[4].build()).faces.length).toBe(3);
    expect(findMeshes(EXAMPLES[6].build()).faces.length).toBe(3);
  });
  it('meshes are clockwise on screen', () => {
    const r = findMeshes(EXAMPLES[1].build());
    for (const f of r.faces) {
      let a = 0;
      for (const h of f.halfEdges) {
        const p = r.pts.get(h.from)!, q = r.pts.get(h.to)!;
        a += p.x * q.y - q.x * p.y;
      }
      expect(a).toBeGreaterThan(0);
    }
  });
});

// Every method must agree with the exact MNA answer for every element of every example.
describe('all methods agree with the exact solver', () => {
  const methods: Method[] = ['auto', 'nodal', 'mesh', 'thevenin', 'norton', 'superposition', 'series-parallel'];
  for (const ex of EXAMPLES.filter((e) => !e.group)) {
    it(ex.name, () => {
      const c = ex.build();
      const nl = buildNetlist(c);
      const exact = solveMna(nl.network);
      for (const b of nl.network.branches) {
        for (const m of methods) {
          for (const kind of ['current', 'voltage'] as const) {
            const res = analyze(c, { kind, el: b.id } as Target, m);
            expect(res.error, `${ex.name} ${m} ${kind} ${b.label}: ${res.error}`).toBeUndefined();
            const ans = res.solution!.answers.find((a) => a.label === `${kind === 'current' ? 'I' : 'V'}_{${b.label}}`);
            expect(ans, `${ex.name} ${m} ${kind} ${b.label} (${res.solution!.method}) missing answer`).toBeDefined();
            const want = kind === 'current' ? (b.type === 'V' ? Math.abs(exact.i[b.id]) : b.type === 'I' ? b.value : Math.abs(exact.i[b.id])) : b.type === 'V' ? b.value : Math.abs(exact.vab[b.id]);
            expect(Math.abs(ans!.value), `${ex.name} ${m}→${res.solution!.method} ${kind} ${b.label}`).toBeCloseTo(want, 6);
          }
        }
      }
      // node voltages
      for (const n of nl.nodeInfo.filter((n) => !n.isRef)) {
        for (const m of methods) {
          const res = analyze(c, { kind: 'nodeVoltage', node: n.keys[0] }, m);
          expect(res.error).toBeUndefined();
          expect(res.solution!.answers[0].value, `${ex.name} ${m} node ${n.name}`).toBeCloseTo(exact.v[n.id], 6);
        }
      }
      // "all" target never errors
      for (const m of methods) expect(analyze(c, { kind: 'all' }, m).error).toBeUndefined();
    });
  }
});

describe('validation', () => {
  it('reports a voltage-source loop', () => {
    const c = EXAMPLES[0].build();
    c.elements.push({ id: 'x', type: 'V', label: 'Vs9', value: 3, a: { x: 2, y: 2 }, b: { x: 2, y: 7 } });
    const res = analyze(c, { kind: 'all' }, 'auto');
    expect(res.error).toMatch(/no unique solution/);
  });
  it('reports a missing resistance', () => {
    const c = EXAMPLES[0].build();
    byLabel(c, 'R1').value = 0;
    expect(analyze(c, { kind: 'all' }, 'auto').error).toMatch(/greater than 0/);
  });
});
