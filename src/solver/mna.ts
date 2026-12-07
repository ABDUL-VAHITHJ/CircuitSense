import type { Network } from '../model/netlist';
import { solveLinear, SingularError } from './linalg';

export interface MnaResult {
  v: Record<string, number>; // node voltages (ref = 0)
  i: Record<string, number>; // branch current flowing a -> b through the element
  vab: Record<string, number>; // V(a) - V(b)
  p: Record<string, number>; // power absorbed (passive sign convention); negative = delivering
}

export class UnsolvableError extends Error {}

/**
 * Modified Nodal Analysis. This is the exact "answer key" used to check every
 * hand-style step the app generates.
 */
export function solveMna(net: Network): MnaResult {
  const nodes = net.nodes.filter((n) => n !== net.ref);
  const idx = new Map(nodes.map((n, i) => [n, i]));
  const vs = net.branches.filter((b) => b.type === 'V');
  const N = nodes.length + vs.length;
  const A = Array.from({ length: N }, () => new Array(N).fill(0));
  const z = new Array(N).fill(0);
  const at = (n: string) => idx.get(n);

  for (const b of net.branches) {
    const i = at(b.n1), j = at(b.n2);
    if (b.type === 'R') {
      const g = 1 / b.value;
      if (i !== undefined) A[i][i] += g;
      if (j !== undefined) A[j][j] += g;
      if (i !== undefined && j !== undefined) {
        A[i][j] -= g;
        A[j][i] -= g;
      }
    } else if (b.type === 'I') {
      // current leaves the source at terminal a (n1)
      if (i !== undefined) z[i] += b.value;
      if (j !== undefined) z[j] -= b.value;
    }
  }
  vs.forEach((b, k) => {
    const r = nodes.length + k;
    const i = at(b.n1), j = at(b.n2);
    if (i !== undefined) {
      A[i][r] += 1;
      A[r][i] += 1;
    }
    if (j !== undefined) {
      A[j][r] -= 1;
      A[r][j] -= 1;
    }
    z[r] = b.value;
  });

  let x: number[];
  try {
    x = N ? solveLinear(A, z) : [];
  } catch (e) {
    if (e instanceof SingularError)
      throw new UnsolvableError(
        'This circuit has no unique solution. Common causes: a loop made only of voltage sources/wires, a current source with no closed path, or a part of the circuit that is floating.',
      );
    throw e;
  }
  const v: Record<string, number> = { [net.ref]: 0 };
  nodes.forEach((n, k) => (v[n] = x[k]));
  const i: Record<string, number> = {};
  const vab: Record<string, number> = {};
  const p: Record<string, number> = {};
  for (const b of net.branches) {
    vab[b.id] = v[b.n1] - v[b.n2];
    if (b.type === 'R') i[b.id] = vab[b.id] / b.value;
    else if (b.type === 'I') i[b.id] = -b.value;
    else i[b.id] = x[nodes.length + vs.indexOf(b)];
    p[b.id] = vab[b.id] * i[b.id];
  }
  return { v, i, vab, p };
}
