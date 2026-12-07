/** Tiny complex-number toolkit for phasor (AC) analysis. DC values are complex numbers with im = 0. */
import { fmtNum } from '../model/units';

export interface Cx {
  re: number;
  im: number;
}

export const cx = (re: number, im = 0): Cx => ({ re, im });
export const ZERO: Cx = { re: 0, im: 0 };
export const ONE: Cx = { re: 1, im: 0 };
export const J: Cx = { re: 0, im: 1 };

export const add = (a: Cx, b: Cx): Cx => ({ re: a.re + b.re, im: a.im + b.im });
export const sub = (a: Cx, b: Cx): Cx => ({ re: a.re - b.re, im: a.im - b.im });
export const mul = (a: Cx, b: Cx): Cx => ({ re: a.re * b.re - a.im * b.im, im: a.re * b.im + a.im * b.re });
export const scale = (a: Cx, k: number): Cx => ({ re: a.re * k, im: a.im * k });
export const neg = (a: Cx): Cx => ({ re: -a.re, im: -a.im });
export const conj = (a: Cx): Cx => ({ re: a.re, im: -a.im });
export const abs = (a: Cx): number => Math.hypot(a.re, a.im);
/** Angle in degrees. */
export const argDeg = (a: Cx): number => (Math.atan2(a.im, a.re) * 180) / Math.PI;
export function div(a: Cx, b: Cx): Cx {
  const d = b.re * b.re + b.im * b.im;
  if (d === 0) return { re: a.re === 0 && a.im === 0 ? NaN : Infinity, im: 0 };
  return { re: (a.re * b.re + a.im * b.im) / d, im: (a.im * b.re - a.re * b.im) / d };
}
export const inv = (a: Cx): Cx => div(ONE, a);
export const polar = (mag: number, deg: number): Cx => ({ re: mag * Math.cos((deg * Math.PI) / 180), im: mag * Math.sin((deg * Math.PI) / 180) });
export const isZero = (a: Cx, eps = 1e-12): boolean => abs(a) < eps;
export const isReal = (a: Cx, rel = 1e-9): boolean => Math.abs(a.im) <= rel * Math.max(1e-12, Math.abs(a.re)) || Math.abs(a.im) < 1e-12;
export const sum = (xs: Cx[]): Cx => xs.reduce(add, ZERO);

export class SingularCxError extends Error {}

/** Solve A x = b over complex numbers (Gaussian elimination, partial pivoting). */
export function solveCx(A: Cx[][], b: Cx[]): Cx[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  const scaleMax = Math.max(1e-30, ...A.flat().map(abs));
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (abs(M[r][c]) > abs(M[piv][c])) piv = r;
    if (abs(M[piv][c]) < 1e-12 * scaleMax) throw new SingularCxError('singular');
    [M[c], M[piv]] = [M[piv], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = div(M[r][c], M[c][c]);
      if (f.re === 0 && f.im === 0) continue;
      for (let k = c; k <= n; k++) M[r][k] = sub(M[r][k], mul(f, M[c][k]));
    }
  }
  return M.map((row, i) => div(row[n], row[i]));
}

/** Clean tiny rounding noise so 3.0000000001 + j1e-17 prints as 3. */
export function tidy(a: Cx): Cx {
  const m = abs(a);
  const re = Math.abs(a.re) < 1e-10 * Math.max(1, m) ? 0 : a.re;
  const im = Math.abs(a.im) < 1e-10 * Math.max(1, m) ? 0 : a.im;
  return { re, im };
}

/** "3 + j4" in LaTeX. */
export function texRect(a: Cx, sig = 4): string {
  const t = tidy(a);
  if (t.im === 0) return fmtNum(t.re, sig);
  const im = `j${fmtNum(Math.abs(t.im), sig)}`;
  if (t.re === 0) return t.im < 0 ? `-${im}` : im;
  return `${fmtNum(t.re, sig)} ${t.im < 0 ? '-' : '+'} ${im}`;
}

/** "5\angle 53.13^\circ" in LaTeX. */
export function texPolar(a: Cx, sig = 4): string {
  const t = tidy(a);
  const m = abs(t);
  if (m === 0) return '0';
  return `${fmtNum(m, sig)}\\angle ${fmtNum(argDeg(t), sig)}^\\circ`;
}

/** Polar form, and rectangular in brackets when it is genuinely complex. */
export function texPhasor(a: Cx, sig = 4): string {
  const t = tidy(a);
  if (t.im === 0) return fmtNum(t.re, sig);
  return `${texPolar(t, sig)} \\;(= ${texRect(t, sig)})`;
}

/** Wrap in brackets when used as a factor. */
export const texFactor = (a: Cx, sig = 4): string => {
  const t = tidy(a);
  const s = texRect(t, sig);
  return t.im !== 0 && t.re !== 0 ? `(${s})` : t.re < 0 || t.im < 0 ? `(${s})` : s;
};

/** Plain-text versions for tables and answers. */
export function fmtPolar(a: Cx, unit: string, sig = 4): string {
  const t = tidy(a);
  const m = abs(t);
  if (m === 0) return `0 ${unit}`;
  return `${Number(m.toPrecision(sig))} ∠ ${Number(argDeg(t).toFixed(2))}° ${unit}`;
}
export function fmtRect(a: Cx, sig = 4): string {
  const t = tidy(a);
  const r = (x: number) => String(Number(x.toPrecision(sig)));
  if (t.im === 0) return r(t.re);
  if (t.re === 0) return `${t.im < 0 ? '−' : ''}j${r(Math.abs(t.im))}`;
  return `${r(t.re)} ${t.im < 0 ? '−' : '+'} j${r(Math.abs(t.im))}`;
}
