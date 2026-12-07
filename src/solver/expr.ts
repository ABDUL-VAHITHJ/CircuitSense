import { fmtNum } from '../model/units';

/** Linear equation: sum(coef[v] * v) = rhs */
export interface Eq {
  coef: Record<string, number>;
  rhs: number;
}

const EPS = 1e-12;

export function texLabel(label: string): string {
  const m = label.match(/^([A-Za-z])(.+)$/);
  if (!m) return label;
  return `${m[1]}_{${m[2]}}`;
}

/** Format k*x term list: e.g. [[6,'V_A'],[-4,'V_B']] -> "6V_A - 4V_B" */
export function texTerms(terms: [number, string][]): string {
  let out = '';
  for (const [k, name] of terms) {
    if (Math.abs(k) < EPS) continue;
    const sign = k < 0 ? '-' : '+';
    const mag = Math.abs(k);
    const coef = Math.abs(mag - 1) < 1e-12 ? '' : fmtNum(mag);
    if (!out) out = (sign === '-' ? '-' : '') + coef + name;
    else out += ` ${sign} ${coef}${name}`;
  }
  return out || '0';
}

export function texEq(eq: Eq, order: string[], tex: Record<string, string>): string {
  const lhs = texTerms(order.map((v) => [eq.coef[v] ?? 0, tex[v]] as [number, string]));
  return `${lhs} = ${fmtNum(eq.rhs)}`;
}

/** Find a small multiplier that turns every coefficient into an integer (textbook "clear the fractions"). */
export function clearingFactor(eq: Eq): number {
  const vals = [...Object.values(eq.coef), eq.rhs].filter((x) => Math.abs(x) > EPS);
  if (!vals.length) return 1;
  const isInt = (x: number) => Math.abs(x - Math.round(x)) < 1e-7 * Math.max(1, Math.abs(x));
  if (vals.every(isInt)) return 1;
  for (let k = 2; k <= 1000; k++) if (vals.every((x) => isInt(x * k))) return k;
  return 1;
}

export function scaleEq(eq: Eq, k: number): Eq {
  const coef: Record<string, number> = {};
  for (const [v, c] of Object.entries(eq.coef)) coef[v] = Math.round(c * k * 1e9) / 1e9;
  return { coef, rhs: Math.round(eq.rhs * k * 1e9) / 1e9 };
}

/** "+ 3" / "- 3" for appending a constant to an expression */
export function signed(x: number): string {
  return x < 0 ? `- ${fmtNum(-x)}` : `+ ${fmtNum(x)}`;
}

/** Join raw LaTeX terms that each start with an explicit sign, cleaning a leading "+". */
export function joinTerms(terms: string[]): string {
  const s = terms.join(' ').trim();
  return s.startsWith('+ ') ? s.slice(2) : s || '0';
}
