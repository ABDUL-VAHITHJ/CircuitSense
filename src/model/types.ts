/** A point on the schematic grid (integer grid units, y grows downward like the screen). */
export interface Pt {
  x: number;
  y: number;
}

/**
 * Element kinds.
 * R resistor, C capacitor, L inductor,
 * V / I independent voltage / current source,
 * E VCVS, G VCCS, H CCVS, F CCCS (dependent sources, SPICE letters),
 * D diode, SW switch, SC short circuit, OC open circuit,
 * OA ideal op-amp, XF transformer (ideal or coupled inductors),
 * W wire, GND ground / reference symbol.
 */
export type ElementType = 'R' | 'C' | 'L' | 'V' | 'I' | 'E' | 'G' | 'H' | 'F' | 'D' | 'SW' | 'SC' | 'OC' | 'OA' | 'XF' | 'W' | 'GND';

/** Component types with exactly two terminals (a, b). */
export type TwoTerminal = 'R' | 'C' | 'L' | 'V' | 'I' | 'E' | 'G' | 'H' | 'F' | 'D' | 'SW' | 'SC' | 'OC';
export type CompType = TwoTerminal | 'OA' | 'XF';

/**
 * Every element is drawn between grid points.
 *  - Voltage-type sources (V, E, H): `a` is the + terminal.
 *  - Current-type sources (I, G, F): the arrow points toward `a` (current leaves the source at `a`).
 *  - Diode: `a` is the anode, `b` the cathode.
 *  - Op-amp: `a` = inverting input (−), `b` = non-inverting input (+), `c` = output.
 *  - Transformer: `a`/`b` primary (dot at `a`), `c`/`d` secondary (dot at `c`).
 *  - Ground: only `a` is used (b === a).
 */
export interface Element {
  id: string;
  type: ElementType;
  label: string;
  /** ohms / farads / henries / volts / amps; gain for dependent sources; forward drop for a diode; turns ratio or L1 for a transformer */
  value: number;
  a: Pt;
  b: Pt;
  c?: Pt;
  d?: Pt;
  /** dependent sources: id of the element whose voltage (E, G) or current (H, F) controls this source */
  ctrl?: string;
  /** independent sources in AC: phase in degrees */
  phase?: number;
  /** independent sources in AC: own frequency in Hz (undefined = the analysis frequency, 0 = DC) */
  freq?: number;
  /** independent sources in transient analysis: off for t < 0, on for t ≥ 0 (a step u(t)) */
  step?: boolean;
  /** switch: closed for t ≥ 0 (and in DC / AC) */
  closed?: boolean;
  /** switch: closed for t < 0. If it differs from `closed`, the switch acts at t = 0 */
  before?: boolean;
  /** transformer: 'ideal' (value = turns ratio N1:N2) or 'coupled' (value = L1, plus L2 and M) */
  xmode?: 'ideal' | 'coupled';
  L2?: number;
  M?: number;
}

export interface Circuit {
  elements: Element[];
}

export type Method = 'auto' | 'nodal' | 'mesh' | 'thevenin' | 'norton' | 'superposition' | 'series-parallel' | 'millman';

/** Which kind of analysis: DC, sinusoidal steady state (phasors), switching transients, or two-port parameters. */
export type Domain = 'auto' | 'dc' | 'ac' | 'transient' | 'twoport';

export interface AnalysisSettings {
  domain: Domain;
  /** AC frequency, in the unit below */
  freq: number;
  freqUnit: 'Hz' | 'rad/s';
  /** are source magnitudes RMS (true) or peak amplitudes (false)? Only changes power formulas. */
  rms: boolean;
  /** two-port terminals: grid point keys of port 1 (+, −) and port 2 (+, −) */
  port?: { p1?: string; q1?: string; p2?: string; q2?: string };
}

export const DEFAULT_ANALYSIS: AnalysisSettings = { domain: 'auto', freq: 50, freqUnit: 'Hz', rms: false };

export const DOMAIN_INFO: Record<Domain, { name: string; short: string; help: string }> = {
  auto: { name: 'Auto (recognise the circuit)', short: 'Auto', help: 'Looks at the circuit and picks DC, AC or transient analysis for you, and says why. A switch that moves or a source that turns on at t = 0 → transient; a source with a frequency or phase → AC; otherwise DC.' },
  dc: { name: 'DC analysis', short: 'DC', help: 'Steady DC: capacitors act as open circuits and inductors as short circuits.' },
  ac: { name: 'AC steady state (phasors)', short: 'AC', help: 'Sinusoidal steady state with phasors and impedances Z_L = jωL, Z_C = 1/(jωC).' },
  transient: { name: 'Transient (switching / step response)', short: 'Transient', help: 'What happens after a switch moves or a step source turns on at t = 0 (RC, RL, RLC).' },
  twoport: { name: 'Two-port parameters', short: 'Two-port', help: 'Z, Y, h, g and ABCD parameters between two ports.' },
};

/** Angular frequency ω in rad/s. */
export const omegaOf = (a: AnalysisSettings) => (a.freqUnit === 'Hz' ? 2 * Math.PI * a.freq : a.freq);

export const METHOD_INFO: Record<Method, { name: string; short: string }> = {
  auto: { name: 'Auto (pick the easiest)', short: 'Auto' },
  nodal: { name: 'Nodal analysis (KCL)', short: 'Nodal' },
  mesh: { name: 'Mesh analysis (KVL)', short: 'Mesh' },
  thevenin: { name: "Thevenin's theorem", short: 'Thevenin' },
  norton: { name: "Norton's theorem", short: 'Norton' },
  superposition: { name: 'Superposition theorem', short: 'Superposition' },
  'series-parallel': { name: 'Series-parallel reduction', short: 'Series-parallel' },
  millman: { name: "Millman's theorem", short: 'Millman' },
};

/** What the student wants to calculate. Nodes are referenced by a grid point key ("x,y") on that node. */
export type Target =
  | { kind: 'all' }
  | { kind: 'current'; el: string }
  | { kind: 'voltage'; el: string }
  | { kind: 'power'; el: string }
  | { kind: 'nodeVoltage'; node: string }
  | { kind: 'thevenin'; el?: string; p?: string; q?: string }
  | { kind: 'norton'; el?: string; p?: string; q?: string }
  | { kind: 'req'; p: string; q: string }
  | { kind: 'maxpower'; el?: string; p?: string; q?: string };

export type TargetKind = Target['kind'];

export const TARGET_INFO: Record<TargetKind, string> = {
  all: 'All node voltages & branch currents',
  current: 'Current through an element',
  voltage: 'Voltage across an element',
  power: 'Power of an element',
  nodeVoltage: 'Voltage at a node',
  thevenin: 'Thevenin equivalent',
  norton: 'Norton equivalent',
  req: 'Equivalent resistance / impedance between two nodes',
  maxpower: 'Maximum power transfer to a load',
};

/** Human names of the element types. */
export const TYPE_NAME: Record<ElementType, string> = {
  R: 'Resistor',
  C: 'Capacitor',
  L: 'Inductor',
  V: 'Voltage source',
  I: 'Current source',
  E: 'VCVS (voltage-controlled voltage source)',
  G: 'VCCS (voltage-controlled current source)',
  H: 'CCVS (current-controlled voltage source)',
  F: 'CCCS (current-controlled current source)',
  D: 'Diode',
  SW: 'Switch',
  SC: 'Short circuit',
  OC: 'Open circuit',
  OA: 'Ideal op-amp',
  XF: 'Transformer',
  W: 'Wire',
  GND: 'Ground (reference)',
};

export const isComp = (t: ElementType): t is CompType => t !== 'W' && t !== 'GND';
export const isMultiPin = (t: ElementType) => t === 'OA' || t === 'XF';
