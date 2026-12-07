import type { AnalysisSettings, Circuit, Element, ElementType, Method, Target } from './types';

let uid = 0;
export const newId = () => `e${Date.now().toString(36)}${(uid++).toString(36)}`;

const el = (type: ElementType, label: string, value: number, a: [number, number], b: [number, number]): Element => ({
  id: newId(),
  type,
  label,
  value,
  a: { x: a[0], y: a[1] },
  b: { x: b[0], y: b[1] },
});
const W = (a: [number, number], b: [number, number]) => el('W', '', 0, a, b);
const G = (a: [number, number]) => el('GND', '', 0, a, a);

export interface Example {
  name: string;
  description: string;
  build: () => Circuit;
  /** suggested target/method, using element labels instead of ids */
  suggest?: { kind: Target['kind']; label?: string; method: Method };
  /** analysis settings to switch to (domain, frequency…) */
  analysis?: Partial<AnalysisSettings>;
  /** two-port examples: port 1 (+, −) and port 2 (+, −) grid points */
  ports?: [[number, number], [number, number], [number, number], [number, number]];
  /** group shown in the example picker */
  group?: string;
}

export const EXAMPLES: Example[] = [
  {
    name: 'Two sources, one unknown node',
    description: 'Classic nodal-analysis warm-up: only one node voltage is unknown.',
    build: () => ({
      elements: [
        el('V', 'Vs1', 10, [2, 2], [2, 7]),
        el('R', 'R1', 2, [2, 2], [7, 2]),
        el('R', 'R2', 4, [7, 2], [7, 7]),
        el('R', 'R3', 6, [7, 2], [12, 2]),
        el('V', 'Vs2', 5, [12, 2], [12, 7]),
        W([2, 7], [12, 7]),
        G([7, 7]),
      ],
    }),
    suggest: { kind: 'current', label: 'R2', method: 'auto' },
  },
  {
    name: 'Single source ladder',
    description: 'One source + series/parallel resistors: solved with R_eq and divider rules.',
    build: () => ({
      elements: [
        el('V', 'Vs1', 24, [2, 2], [2, 7]),
        el('R', 'R1', 4, [2, 2], [6, 2]),
        el('R', 'R2', 12, [6, 2], [6, 7]),
        el('R', 'R3', 2, [6, 2], [10, 2]),
        el('R', 'R4', 4, [10, 2], [10, 7]),
        W([2, 7], [10, 7]),
        G([2, 7]),
      ],
    }),
    suggest: { kind: 'current', label: 'R4', method: 'auto' },
  },
  {
    name: 'Supernode',
    description: 'A voltage source between two non-ground nodes → supernode.',
    build: () => ({
      elements: [
        el('I', 'Is1', 2, [2, 2], [2, 7]),
        W([2, 2], [4, 2]),
        el('R', 'R1', 2, [4, 2], [4, 7]),
        el('V', 'Vs1', 6, [9, 2], [4, 2]),
        el('R', 'R2', 4, [9, 2], [9, 7]),
        W([9, 2], [12, 2]),
        el('R', 'R3', 3, [12, 2], [12, 7]),
        W([2, 7], [12, 7]),
        G([7, 7]),
      ],
    }),
    suggest: { kind: 'all', method: 'nodal' },
  },
  {
    name: 'Supermesh',
    description: 'A current source shared by two meshes → supermesh.',
    build: () => ({
      elements: [
        el('V', 'Vs1', 20, [2, 2], [2, 7]),
        el('R', 'R1', 4, [2, 2], [7, 2]),
        el('I', 'Is1', 3, [7, 2], [7, 7]),
        el('R', 'R2', 6, [7, 2], [12, 2]),
        el('R', 'R3', 2, [12, 2], [12, 7]),
        W([2, 7], [12, 7]),
        G([2, 7]),
      ],
    }),
    suggest: { kind: 'current', label: 'R3', method: 'mesh' },
  },
  {
    name: 'Wheatstone bridge (Thevenin)',
    description: 'Find the current in the bridge resistor RL using Thevenin\'s theorem.',
    build: () => ({
      elements: [
        el('V', 'Vs1', 10, [1, 2], [1, 10]),
        W([1, 2], [9, 2]),
        el('R', 'R1', 10, [5, 2], [5, 6]),
        el('R', 'R2', 20, [5, 6], [5, 10]),
        el('R', 'R3', 30, [9, 2], [9, 6]),
        el('R', 'R4', 40, [9, 6], [9, 10]),
        el('R', 'RL', 10, [5, 6], [9, 6]),
        W([1, 10], [9, 10]),
        G([1, 10]),
      ],
    }),
    suggest: { kind: 'current', label: 'RL', method: 'thevenin' },
  },
  {
    name: 'Voltage + current source (superposition)',
    description: 'Two different sources: a good superposition exercise.',
    build: () => ({
      elements: [
        el('V', 'Vs1', 12, [2, 2], [2, 7]),
        el('R', 'R1', 6, [2, 2], [7, 2]),
        el('R', 'R2', 3, [7, 2], [7, 7]),
        el('R', 'R3', 2, [7, 2], [11, 2]),
        el('I', 'Is1', 2, [11, 2], [11, 7]),
        W([2, 7], [11, 7]),
        G([7, 7]),
      ],
    }),
    suggest: { kind: 'current', label: 'R2', method: 'superposition' },
  },
  {
    name: 'Three meshes',
    description: 'A 3-mesh circuit: compare how many equations mesh vs nodal needs.',
    build: () => ({
      elements: [
        el('V', 'Vs1', 15, [1, 2], [1, 8]),
        el('R', 'R1', 5, [1, 2], [5, 2]),
        el('R', 'R2', 10, [5, 2], [5, 8]),
        el('R', 'R3', 2, [5, 2], [9, 2]),
        el('R', 'R4', 4, [9, 2], [9, 8]),
        el('R', 'R5', 8, [9, 2], [13, 2]),
        el('V', 'Vs2', 6, [13, 8], [13, 2]),
        W([1, 8], [13, 8]),
        G([5, 8]),
      ],
    }),
    suggest: { kind: 'all', method: 'mesh' },
  },
  {
    name: "Millman's theorem (parallel sources)",
    description: 'Several source branches in parallel: V = (ΣE/R) ÷ (Σ1/R) in one line.',
    build: () => ({
      elements: [
        el('R', 'R1', 4, [2, 2], [2, 5]),
        el('V', 'V1', 12, [2, 5], [2, 9]),
        el('R', 'R2', 3, [6, 2], [6, 5]),
        el('V', 'V2', 6, [6, 5], [6, 9]),
        el('R', 'R3', 6, [10, 2], [10, 9]),
        W([2, 2], [10, 2]),
        W([2, 9], [10, 9]),
        G([2, 9]),
      ],
    }),
    suggest: { kind: 'voltage', label: 'R3', method: 'auto' },
  },
  {
    group: 'Capacitors & inductors (DC)',
    name: 'Series capacitors on a battery',
    description: 'Series capacitors share the same charge: V₁ = Q/C₁, V₂ = Q/C₂.',
    build: () => ({
      elements: [el('V', 'V1', 30, [2, 2], [2, 7]), el('C', 'C1', 30e-6, [2, 2], [7, 2]), el('C', 'C2', 20e-6, [7, 2], [7, 7]), W([2, 7], [7, 7]), G([2, 7])],
    }),
    suggest: { kind: 'voltage', label: 'C1', method: 'auto' },
  },
  {
    group: 'Capacitors & inductors (DC)',
    name: 'Capacitor network (C_eq, charge, energy)',
    description: 'Combine to C_eq, find Q = C_eq·V, then share the charge back out. Energy W = ½CV².',
    build: () => ({
      elements: [
        el('V', 'V1', 12, [2, 2], [2, 7]),
        el('C', 'C1', 6e-6, [2, 2], [6, 2]),
        el('C', 'C2', 2e-6, [6, 2], [6, 7]),
        el('C', 'C3', 4e-6, [10, 2], [10, 7]),
        W([6, 2], [10, 2]),
        W([2, 7], [10, 7]),
        G([2, 7]),
      ],
    }),
    suggest: { kind: 'all', method: 'auto' },
  },
  {
    group: 'Capacitors & inductors (DC)',
    name: 'Parallel inductors in DC',
    description: 'In DC steady state the inductors are shorts; the current splits in the inverse ratio of L.',
    build: () => ({
      elements: [
        el('V', 'V1', 12, [2, 2], [2, 7]),
        el('R', 'R1', 4, [2, 2], [6, 2]),
        el('L', 'L1', 2, [6, 2], [6, 7]),
        el('L', 'L2', 6, [10, 2], [10, 7]),
        W([6, 2], [10, 2]),
        W([2, 7], [10, 7]),
        G([2, 7]),
      ],
    }),
    suggest: { kind: 'current', label: 'L1', method: 'auto' },
  },
  // ------------------------------------------------------------ dependent sources, op-amps, diodes
  (() => {
    const ex: Example = {
      group: 'Dependent sources, op-amps & diodes',
      name: 'VCCS (nodal with a dependent source)',
      description: 'A voltage-controlled current source set by the voltage across R2.',
      build: () => {
        const r2 = el('R', 'R2', 4, [7, 2], [7, 7]);
        return {
          elements: [el('V', 'Vs1', 10, [2, 2], [2, 7]), el('R', 'R1', 2, [2, 2], [7, 2]), r2, { ...el('G', 'G1', 0.5, [11, 2], [11, 7]), ctrl: r2.id }, W([7, 2], [11, 2]), W([2, 7], [11, 7]), G([2, 7])],
        };
      },
      suggest: { kind: 'current', label: 'R2', method: 'nodal' },
    };
    return ex;
  })(),
  {
    group: 'Dependent sources, op-amps & diodes',
    name: 'CCVS (Thevenin with a test source)',
    description: 'A current-controlled voltage source: Thevenin resistance needs a test source because the dependent source stays on.',
    build: () => {
      const r1 = el('R', 'R1', 2, [2, 2], [6, 2]);
      return {
        elements: [el('V', 'Vs1', 10, [2, 2], [2, 7]), r1, el('R', 'R2', 4, [6, 2], [6, 7]), { ...el('H', 'H1', 3, [6, 2], [10, 2]), ctrl: r1.id }, el('R', 'RL', 2, [10, 2], [10, 7]), W([2, 7], [10, 7]), G([2, 7])],
      };
    },
    suggest: { kind: 'thevenin', label: 'RL', method: 'thevenin' },
  },
  {
    group: 'Dependent sources, op-amps & diodes',
    name: 'Inverting amplifier',
    description: 'Ideal op-amp with Rf/Rin = 10: the output is −10 × the input.',
    build: () => ({
      elements: [
        el('V', 'Vs1', 1, [0, 1], [0, 5]),
        el('R', 'Rin', 1000, [0, 1], [4, 1]),
        { ...el('OA', 'U1', 0, [4, 1], [4, 3]), c: { x: 8, y: 2 } },
        W([4, 1], [4, -1]),
        el('R', 'Rf', 10000, [4, -1], [8, -1]),
        W([8, -1], [8, 2]),
        W([8, 2], [10, 2]),
        el('R', 'RL', 2000, [10, 2], [10, 5]),
        W([4, 3], [4, 5]),
        W([0, 5], [10, 5]),
        G([4, 5]),
      ],
    }),
    suggest: { kind: 'voltage', label: 'RL', method: 'nodal' },
  },
  {
    group: 'Dependent sources, op-amps & diodes',
    name: 'Non-inverting amplifier',
    description: 'Gain = 1 + Rf/R1 = 4.',
    build: () => ({
      elements: [
        { ...el('OA', 'U1', 0, [4, 1], [4, 3]), c: { x: 8, y: 2 } },
        W([4, 3], [4, 4]),
        el('V', 'Vs1', 2, [4, 4], [4, 7]),
        W([4, 1], [4, -1]),
        el('R', 'Rf', 3000, [4, -1], [8, -1]),
        W([8, -1], [8, 2]),
        W([4, 1], [2, 1]),
        el('R', 'R1', 1000, [2, 1], [2, 7]),
        W([8, 2], [10, 2]),
        el('R', 'RL', 1000, [10, 2], [10, 7]),
        W([2, 7], [10, 7]),
        G([6, 7]),
      ],
    }),
    suggest: { kind: 'voltage', label: 'RL', method: 'nodal' },
  },
  {
    group: 'Dependent sources, op-amps & diodes',
    name: 'Which diode conducts?',
    description: 'Two diodes (0.7 V model), one forward and one reverse biased: assume-and-check.',
    build: () => ({
      elements: [el('V', 'Vs1', 5, [2, 2], [2, 7]), el('R', 'R1', 1000, [2, 2], [6, 2]), el('D', 'D1', 0.7, [6, 2], [6, 7]), W([6, 2], [10, 2]), el('R', 'R2', 1000, [10, 2], [10, 5]), el('D', 'D2', 0.7, [10, 7], [10, 5]), W([2, 7], [10, 7]), G([2, 7])],
    }),
    suggest: { kind: 'current', label: 'R1', method: 'auto' },
  },
  {
    group: 'Dependent sources, op-amps & diodes',
    name: 'Maximum power transfer (DC)',
    description: 'Find the load resistance that receives the most power.',
    build: () => ({
      elements: [el('V', 'Vs1', 12, [2, 2], [2, 7]), el('R', 'R1', 6, [2, 2], [6, 2]), el('R', 'R2', 3, [6, 2], [6, 7]), el('R', 'R3', 2, [6, 2], [10, 2]), el('R', 'RL', 8, [10, 2], [10, 7]), W([2, 7], [10, 7]), G([2, 7])],
    }),
    suggest: { kind: 'maxpower', label: 'RL', method: 'thevenin' },
  },
  // ------------------------------------------------------------ AC
  {
    group: 'AC steady state (phasors)',
    name: 'Series RLC at 50 Hz',
    description: 'Impedances, phasor current and the phase angle of a series RLC circuit.',
    build: () => ({
      elements: [el('V', 'Vs1', 10, [2, 2], [2, 7]), el('R', 'R1', 10, [2, 2], [6, 2]), el('L', 'L1', 0.05, [6, 2], [10, 2]), el('C', 'C1', 100e-6, [10, 2], [10, 7]), W([2, 7], [10, 7]), G([2, 7])],
    }),
    suggest: { kind: 'power', label: 'R1', method: 'nodal' },
    analysis: { domain: 'ac', freq: 50, freqUnit: 'Hz' },
  },
  {
    group: 'AC steady state (phasors)',
    name: 'AC maximum power (conjugate match)',
    description: 'Thevenin impedance seen by the load and the conjugate-matched load.',
    build: () => ({
      elements: [el('V', 'Vs1', 10, [2, 2], [2, 7]), el('R', 'R1', 10, [2, 2], [6, 2]), el('C', 'C1', 100e-6, [6, 2], [6, 7]), el('R', 'RL', 5, [6, 2], [10, 2]), W([10, 2], [10, 7]), W([2, 7], [10, 7]), G([2, 7])],
    }),
    suggest: { kind: 'maxpower', label: 'RL', method: 'thevenin' },
    analysis: { domain: 'ac', freq: 1000, freqUnit: 'rad/s' },
  },
  {
    group: 'AC steady state (phasors)',
    name: 'Ideal transformer',
    description: 'A 10:1 transformer: the load current is 10× the primary current.',
    build: () => ({
      elements: [
        el('V', 'Vs1', 100, [2, 2], [2, 6]),
        W([2, 2], [5, 2]),
        { ...el('XF', 'T1', 10, [5, 2], [5, 5]), c: { x: 8, y: 2 }, d: { x: 8, y: 5 }, xmode: 'ideal' as const },
        W([2, 6], [5, 6]),
        W([5, 5], [5, 6]),
        W([8, 2], [11, 2]),
        el('R', 'RL', 10, [11, 2], [11, 5]),
        W([8, 5], [11, 5]),
        G([2, 6]),
        G([11, 5]),
      ],
    }),
    suggest: { kind: 'current', label: 'RL', method: 'nodal' },
    analysis: { domain: 'ac', freq: 50, freqUnit: 'Hz' },
  },
  {
    group: 'AC steady state (phasors)',
    name: 'DC + AC superposition',
    description: 'A DC source and an AC source at the same time: superposition in the time domain.',
    build: () => ({
      elements: [{ ...el('V', 'Vs1', 5, [2, 2], [2, 7]), freq: 0 }, el('R', 'R1', 10, [2, 2], [6, 2]), el('L', 'L1', 0.01, [6, 2], [6, 7]), el('R', 'R2', 10, [6, 2], [10, 2]), el('V', 'Vs2', 10, [10, 2], [10, 7]), W([2, 7], [10, 7]), G([2, 7])],
    }),
    suggest: { kind: 'current', label: 'R1', method: 'superposition' },
    analysis: { domain: 'ac', freq: 1000, freqUnit: 'rad/s' },
  },
  {
    group: 'AC steady state (phasors)',
    name: 'Parallel RLC resonance',
    description: 'A current source drives R ∥ L ∥ C: ω₀ = 1/√(LC), Q = R√(C/L), frequency response.',
    build: () => ({
      elements: [el('I', 'Is1', 1, [2, 2], [2, 7]), el('R', 'R1', 100, [6, 2], [6, 7]), el('L', 'L1', 0.01, [10, 2], [10, 7]), el('C', 'C1', 100e-6, [14, 2], [14, 7]), W([2, 2], [14, 2]), W([2, 7], [14, 7]), G([2, 7])],
    }),
    suggest: { kind: 'voltage', label: 'R1', method: 'auto' },
    analysis: { domain: 'ac', freq: 800, freqUnit: 'rad/s' },
  },
  {
    group: 'AC steady state (phasors)',
    name: 'Power factor correction',
    description: '230 V RMS, 50 Hz feeding an RL load: find P, Q, pf and the capacitor that brings pf to 1 (or 0.95).',
    build: () => ({
      elements: [{ ...el('V', 'Vs1', 230, [2, 2], [2, 7]), freq: 50 }, el('R', 'R1', 10, [2, 2], [7, 2]), el('L', 'L1', 0.05, [7, 2], [7, 7]), W([2, 7], [7, 7]), G([2, 7])],
    }),
    suggest: { kind: 'all', method: 'auto' },
    analysis: { domain: 'auto', rms: true },
  },
  {
    group: 'AC steady state (phasors)',
    name: 'Balanced three-phase (Y-Y)',
    description: '120 V RMS per phase, 60 Hz, 120° apart: V_L = √3·V_p, zero neutral current, P = √3·V_L·I_L·cos θ.',
    build: () => {
      const ph = (x: number, n: string, deg: number) => [
        { ...el('V', `V${n}`, 120, [x, 2], [x, 9]), phase: deg, freq: 60 },
        el('R', `R${n}`, 10, [x, 2], [x + 6, 2]),
        el('L', `L${n}`, 0.02, [x + 6, 2], [x + 6, 9]),
      ];
      return { elements: [...ph(2, 'a', 0), ...ph(11, 'b', -120), ...ph(20, 'c', 120), W([2, 9], [26, 9]), G([2, 9])] };
    },
    suggest: { kind: 'all', method: 'auto' },
    analysis: { domain: 'auto', rms: true },
  },
  // ------------------------------------------------------------ transients
  {
    group: 'Transients',
    name: 'RC charging (step input)',
    description: 'A 10 V step charges a capacitor through 1 kΩ: τ = RC = 1 ms.',
    build: () => ({
      elements: [{ ...el('V', 'Vs1', 10, [2, 2], [2, 7]), step: true }, el('R', 'R1', 1000, [2, 2], [7, 2]), el('C', 'C1', 1e-6, [7, 2], [7, 7]), W([2, 7], [7, 7]), G([2, 7])],
    }),
    suggest: { kind: 'voltage', label: 'C1', method: 'auto' },
    analysis: { domain: 'transient' },
  },
  {
    group: 'Transients',
    name: 'RL circuit: switch opens at t = 0',
    description: 'The inductor current cannot jump: it decays through R1 + R2.',
    build: () => ({
      elements: [
        el('V', 'Vs1', 10, [2, 2], [2, 7]),
        { ...el('SW', 'S1', 0, [2, 2], [6, 2]), closed: false, before: true },
        el('R', 'R2', 8, [6, 2], [6, 7]),
        el('R', 'R1', 2, [6, 2], [10, 2]),
        el('L', 'L1', 0.5, [10, 2], [10, 7]),
        W([2, 7], [10, 7]),
        G([2, 7]),
      ],
    }),
    suggest: { kind: 'current', label: 'L1', method: 'auto' },
    analysis: { domain: 'transient' },
  },
  {
    group: 'Transients',
    name: 'Series RLC step response',
    description: 'Second order: α = R/2L, ω₀ = 1/√(LC). Try R1 = 63.2 Ω (critical) or 100 Ω (overdamped).',
    build: () => ({
      elements: [{ ...el('V', 'Vs1', 10, [2, 2], [2, 7]), step: true }, el('R', 'R1', 10, [2, 2], [6, 2]), el('L', 'L1', 0.1, [6, 2], [10, 2]), el('C', 'C1', 100e-6, [10, 2], [10, 7]), W([2, 7], [10, 7]), G([2, 7])],
    }),
    suggest: { kind: 'voltage', label: 'C1', method: 'auto' },
    analysis: { domain: 'transient' },
  },
  // ------------------------------------------------------------ two-port
  {
    group: 'Two-port networks',
    name: 'T network',
    description: 'Z, Y, h, g and ABCD parameters of a resistive T network.',
    build: () => ({
      elements: [
        el('OC', 'P1', 0, [2, 2], [2, 6]),
        el('R', 'R1', 2, [2, 2], [6, 2]),
        el('R', 'R2', 4, [6, 2], [6, 6]),
        el('R', 'R3', 6, [6, 2], [10, 2]),
        el('OC', 'P2', 0, [10, 2], [10, 6]),
        W([2, 6], [10, 6]),
        G([6, 6]),
      ],
    }),
    suggest: { kind: 'all', method: 'auto' },
    analysis: { domain: 'twoport' },
    ports: [
      [2, 2],
      [2, 6],
      [10, 2],
      [10, 6],
    ],
  },
];
