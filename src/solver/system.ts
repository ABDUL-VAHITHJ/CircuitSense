import { fmtNum } from '../model/units';
import { det, solveLinear } from './linalg';
import { clearingFactor, scaleEq, texEq, type Eq } from './expr';
import type { Step } from './types';

const mat = (rows: string[][]) => `\\begin{bmatrix} ${rows.map((r) => r.join(' & ')).join(' \\\\ ')} \\end{bmatrix}`;

/** Simplify each equation (clear fractions) and return the display line. */
export function simplifyForDisplay(eq: Eq, order: string[], tex: Record<string, string>): { eq: Eq; lines: string[] } {
  const k = clearingFactor(eq);
  const lines: string[] = [];
  if (k > 1) {
    const s = scaleEq(eq, k);
    lines.push(`\\text{Multiply every term by } ${k}: \\quad ${texEq(s, order, tex)}`);
    return { eq: s, lines };
  }
  lines.push(texEq(eq, order, tex));
  return { eq, lines };
}

/**
 * Solve the final set of equations with beginner-friendly steps:
 * 1 unknown -> divide; 2-3 unknowns -> Cramer's rule; more -> matrix + elimination.
 */
export function solveSystemSteps(
  eqs: Eq[],
  vars: string[],
  tex: Record<string, string>,
  unit: string,
): { steps: Step[]; values: Record<string, number> } {
  const n = vars.length;
  const values: Record<string, number> = {};
  if (n === 0) return { steps: [], values };
  const A = eqs.map((e) => vars.map((v) => e.coef[v] ?? 0));
  const b = eqs.map((e) => e.rhs);
  const x = solveLinear(A, b);
  vars.forEach((v, i) => (values[v] = x[i]));
  const u = unit ? `\\,\\text{${unit}}` : '';

  if (n === 1) {
    const a = A[0][0];
    return {
      values,
      steps: [
        {
          title: `Solve for $${tex[vars[0]]}$`,
          text: 'Only one unknown, so just divide both sides by its coefficient.',
          math: [`${tex[vars[0]]} = \\frac{${fmtNum(b[0])}}{${fmtNum(a)}} = ${fmtNum(x[0])}${u}`],
        },
      ],
    };
  }

  // independent equations (each has one unknown): no simultaneous solving needed
  const singles = A.map((r) => r.filter((c) => Math.abs(c) > 1e-12).length);
  if (singles.every((k) => k === 1) && new Set(A.map((r) => r.findIndex((c) => Math.abs(c) > 1e-12))).size === n) {
    return {
      values,
      steps: [
        {
          title: 'Solve each equation',
          text: 'Each equation has only one unknown, so solve them one by one.',
          math: A.map((r, i) => {
            const j = r.findIndex((c) => Math.abs(c) > 1e-12);
            return `${tex[vars[j]]} = \\frac{${fmtNum(b[i])}}{${fmtNum(r[j])}} = ${fmtNum(x[j])}${u}`;
          }),
        },
      ],
    };
  }

  const all = eqs.map((e) => texEq(e, vars, tex));
  const matrixForm = `${mat(A.map((r) => r.map((c) => fmtNum(c))))} ${mat(vars.map((v) => [tex[v]]))} = ${mat(b.map((c) => [fmtNum(c)]))}`;

  if (n <= 3) {
    const D = det(A);
    const sub: string[] = [];
    vars.forEach((v, i) => {
      const Ai = A.map((r, ri) => r.map((c, ci) => (ci === i ? b[ri] : c)));
      const Di = det(Ai);
      sub.push(`\\Delta_{${i + 1}} = \\begin{vmatrix} ${Ai.map((r) => r.map((c) => fmtNum(c)).join(' & ')).join(' \\\\ ')} \\end{vmatrix} = ${fmtNum(Di, 6)}`);
      sub.push(`${tex[v]} = \\frac{\\Delta_{${i + 1}}}{\\Delta} = \\frac{${fmtNum(Di, 6)}}{${fmtNum(D, 6)}} = ${fmtNum(x[i])}${u}`);
    });
    return {
      values,
      steps: [
        {
          title: `Solve the ${n} equations (Cramer's rule)`,
          text: `We have ${n} equations and ${n} unknowns:`,
          math: [...all, '\\text{In matrix form:}\\quad ' + matrixForm],
          tip: n === 2
            ? "You can also solve 2 equations by substitution: rearrange one for a variable and put it into the other. Cramer's rule is just a neat shortcut."
            : "Most scientific calculators (e.g. the EQN mode) can solve 3 equations directly. Use it to check your hand work.",
        },
        {
          title: 'Determinants',
          text: "Cramer's rule: replace column $k$ of the coefficient matrix with the right-hand side to get $\\Delta_k$, then divide by $\\Delta$.",
          math: [
            `\\Delta = \\begin{vmatrix} ${A.map((r) => r.map((c) => fmtNum(c)).join(' & ')).join(' \\\\ ')} \\end{vmatrix} = ${fmtNum(D, 6)}`,
            ...sub,
          ],
        },
      ],
    };
  }

  return {
    values,
    steps: [
      {
        title: `Solve the ${n} equations`,
        text: `With ${n} unknowns it is easiest to write the matrix form and solve it by Gaussian elimination (or a calculator / MATLAB).`,
        math: [...all, matrixForm, ...vars.map((v, i) => `${tex[v]} = ${fmtNum(x[i])}${u}`)],
      },
    ],
  };
}
