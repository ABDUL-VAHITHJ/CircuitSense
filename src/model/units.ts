/** Helpers for reading and writing engineering values like "4.7k", "10 mA", "2.2 kΩ". */

const PREFIX: Record<string, number> = {
  T: 1e12, G: 1e9, M: 1e6, meg: 1e6, k: 1e3, K: 1e3, '': 1, m: 1e-3, u: 1e-6, 'µ': 1e-6, 'μ': 1e-6, n: 1e-9, p: 1e-12,
};

/** Parse a user-typed value. Returns NaN when it cannot be read. */
export function parseValue(input: string): number {
  let s = input.trim().replace(/\s+/g, '').replace(/,/g, '');
  if (!s) return NaN;
  // strip unit words/symbols at the end
  s = s.replace(/(ohms?|Ω|Ω|V|A|volts?|amps?|W)$/i, '');
  const m = s.match(/^([-+]?\d*\.?\d+(?:e[-+]?\d+)?)(meg|[TGMkKmuµμnp]?)$/);
  if (!m) return NaN;
  const num = parseFloat(m[1]);
  return num * (PREFIX[m[2]] ?? 1);
}

const UNIT_SYMBOL = { R: 'Ω', V: 'V', I: 'A', W: 'W' } as const;

/** Round to `sig` significant digits and drop trailing zeros. */
export function roundSig(x: number, sig = 4): number {
  if (!isFinite(x) || x === 0) return x === 0 ? 0 : x;
  const r = Number(x.toPrecision(sig));
  return Object.is(r, -0) ? 0 : r;
}

/** Plain number for equations: 4 significant digits, no exponent for normal ranges. */
export function fmtNum(x: number, sig = 4): string {
  if (!isFinite(x)) return x > 0 ? '\\infty' : '-\\infty';
  let r = roundSig(x, sig);
  if (Math.abs(r) < 1e-12) r = 0;
  const abs = Math.abs(r);
  if (abs !== 0 && (abs >= 1e7 || abs < 1e-4)) {
    const [mant, exp] = r.toExponential(sig - 1).split('e');
    return `${String(Number(mant))}\\times10^{${Number(exp)}}`;
  }
  return String(r);
}

function engParts(x: number, sig: number): { num: number; prefix: string } {
  if (Math.abs(x) < 1e-15) return { num: 0, prefix: '' };
  const steps: [number, string][] = [
    [1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'µ'], [1e-9, 'n'],
  ];
  const abs = Math.abs(x);
  for (const [f, p] of steps) {
    if (abs >= f * 0.99995) return { num: roundSig(x / f, sig), prefix: p };
  }
  return { num: roundSig(x / 1e-12, sig), prefix: 'p' };
}

/** Value with an engineering prefix and unit, e.g. 0.0025 A -> "2.5 mA". */
export function fmtEng(x: number, unit: string, sig = 4): string {
  if (!isFinite(x)) return `∞ ${unit}`;
  const { num, prefix } = engParts(x, sig);
  return `${num} ${prefix}${unit}`;
}

/** LaTeX version of fmtEng, e.g. "2.5\\,\\text{mA}". */
export function texEng(x: number, unit: string, sig = 4): string {
  if (!isFinite(x)) return `\\infty`;
  const { num, prefix } = engParts(x, sig);
  const p = prefix === 'µ' ? '\\mu' : prefix ? `\\text{${prefix}}` : '';
  const u = unit === 'Ω' ? '\\Omega' : unit ? `\\text{${unit}}` : '';
  return `${fmtNum(num, sig)}\\,${p}${u}`;
}

export function unitOf(type: 'R' | 'V' | 'I'): string {
  return UNIT_SYMBOL[type];
}

export function fmtElementValue(type: string, value: number): string {
  if (type === 'R' || type === 'V' || type === 'I') return fmtEng(value, UNIT_SYMBOL[type]);
  return '';
}
