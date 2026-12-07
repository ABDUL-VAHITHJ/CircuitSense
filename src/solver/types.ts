import type { Method } from '../model/types';
export type { Method };

/** One explained step of a solution. Text may contain inline math as $...$ and **bold**. */
export interface Step {
  title: string;
  text?: string;
  math?: string[]; // display equations (LaTeX)
  tip?: string; // beginner tip
  highlight?: string[]; // element ids to light up on the schematic
  sub?: Step[]; // optional nested steps (shown collapsed)
  figure?: Figure;
  kind?: 'normal' | 'answer' | 'check' | 'info';
}

export interface PlotSeries {
  name: string;
  xs: number[];
  ys: number[];
}

export type Figure =
  | { type: 'thevenin'; vth: number; rth: number; rl?: number; loadLabel?: string; vthText?: string; rthText?: string; rlText?: string; z?: boolean }
  | { type: 'norton'; in: number; rn: number; rl?: number; loadLabel?: string; inText?: string; rnText?: string; rlText?: string; z?: boolean }
  | {
      type: 'plot';
      title: string;
      xLabel: string;
      yLabel: string;
      xUnit: string;
      yUnit: string;
      series: PlotSeries[];
      marks?: { x: number; y: number; label: string }[];
      /** logarithmic x axis (frequency response) */
      logX?: boolean;
    };

export interface Answer {
  label: string; // LaTeX
  value: number;
  unit: string;
  note?: string; // e.g. "flows from A to B"
  /** preformatted value (phasors, time functions) shown instead of value + unit */
  text?: string;
}

export interface TableRow {
  id: string;
  label: string;
  type: string;
  value: number;
  valueText?: string;
  vText?: string;
  iText?: string;
  pText?: string;
  from: string;
  to: string;
  voltage: number; // V(a) - V(b)
  current: number; // a -> b through element
  power: number; // absorbed (+) / delivered (-)
}

export interface MeshOverlay {
  name: string;
  cx: number; // grid units
  cy: number;
  r: number;
}

export interface Solution {
  method: Method;
  methodName: string;
  why: string;
  steps: Step[];
  answers: Answer[];
  table: TableRow[];
  nodeVoltages: { name: string; value: number; text?: string }[];
  warnings: string[];
  meshes?: MeshOverlay[];
  /** extra line under the results table (sign conventions, phasor convention) */
  tableNote?: string;
  /** label for the domain, e.g. "AC at ω = 1000 rad/s" */
  domainLabel?: string;
}
